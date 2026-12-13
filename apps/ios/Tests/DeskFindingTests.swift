import XCTest

@testable import Marginalia

@MainActor private final class Finder: DeskSource {
  var owner: String? = "reader"
  var answers = [String: String]()
  var refusals = [String: String]()
  private(set) var calls = [(path: String, args: [String: Any])]()
  private(set) var opened = [String]()

  func query<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try answer(path, args)
  }

  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try answer(path, args)
  }

  func invoke<T: Decodable>(_ kind: String, _ path: String, _ args: [String: Any]) async throws
    -> T
  { try answer(path, args) }

  func readArticle(_ articleID: String, unit: Int?) async throws -> Story {
    opened.append(articleID)
    return Story(title: articleID, paragraphs: ["Text"])
  }

  func made(_ path: String) -> [[String: Any]] { calls.filter { $0.path == path }.map(\.args) }

  private func answer<T: Decodable>(_ path: String, _ args: [String: Any]) throws -> T {
    calls.append((path, args))
    if let reason = refusals[path] { throw Refusal(reason: reason) }
    guard let json = answers[path] else { throw ReaderError.service }
    return try JSONDecoder().decode(T.self, from: Data(json.utf8))
  }
}

@MainActor final class DeskFindingTests: XCTestCase {
  private func ask(_ topic: String, _ scope: DeskScope = .articles, time: DeskTime? = nil)
    -> AccountAsk
  { AccountAsk(owner: "reader", time: time, topic: topic, visit: 1, scope: scope) }

  private func match(_ id: String, _ title: String, _ minutes: Int = 6) -> String {
    #"{"articleId":"\#(id)","title":"\#(title)","author":null,"source":null,"url":"https://example.org/\#(id)","minutes":\#(minutes),"status":"Up next"}"#
  }

  private func finder() -> Finder {
    let finder = Finder()
    finder.answers = [
      "titleSearch:matchTitles": "[\(match("a", "Tea and time"))]",
      "titleSearch:matchText": "[]",
      "library:find":
        "{\"matches\":[\(match("a", "Tea and time")),\(match("b", "Kettles", 14))],\"more\":false}",
      "library:search":
        #"{"matches":[{"articleId":"b","reason":"Explains how water boils."},{"articleId":"gone","reason":"No."}]}"#,
      "actions/bible:suggest":
        #"{"passages":[{"reference":"Psalms 23","title":"Rest","minutes":1,"reason":"A quiet psalm."}],"notice":null}"#,
      "notesSearch:find":
        #"[{"kind":"note","id":"n1","articleId":"a","articleTitle":"Tea and time","text":"My thought","quote":"Steep it","paragraphIndex":3}]"#,
    ]
    return finder
  }

  func testMeaningAddsMatchesAndTheirReasons() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("tea"), from: finder)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["a", "b"])
    XCTAssertEqual(
      picks.deal.cards.map(\.reason), ["Your topic is in the title.", "Explains how water boils."])
    XCTAssertTrue(picks.deal.found.steps.isEmpty)
    XCTAssertTrue(finder.made("actions/bible:suggest").isEmpty)
  }

  func testTimeLimitAppliesToMeaningAndOffersTheShortest() async {
    let finder = finder()
    finder.answers["titleSearch:matchTitles"] = "[]"
    finder.answers["library:find"] = "{\"matches\":[\(match("b", "Kettles", 14))],\"more\":false}"
    let picks = AccountPicks()
    await picks.load(ask("tea", time: .ten), from: finder)
    XCTAssertTrue(picks.deal.cards.isEmpty)
    XCTAssertEqual(picks.deal.shortest?.article, "b")
    XCTAssertEqual(picks.deal.shortest?.role, .longer)
  }

  func testMixedResultsTakeTurns() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("rest", .mixed, time: .twenty), from: finder)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["a", "bible:Psalms 23", "b"])
    XCTAssertEqual(finder.made("actions/bible:suggest").first?["minutes"] as? Int, 20)
  }

  func testBibleOnlyLeavesArticlesAndNotesAlone() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("rest", .bible), from: finder)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["bible:Psalms 23"])
    XCTAssertEqual(finder.calls.map(\.path), ["actions/bible:suggest"])
  }

  func testTypedReferenceOpensThePassageWithoutASearch() async throws {
    let finder = finder()
    finder.answers["actions/bible:openReading"] = #""passage1""#
    let picks = AccountPicks()
    await picks.load(ask("jhn 3:16", .mixed, time: .five), from: finder)
    XCTAssertTrue(finder.calls.isEmpty)
    XCTAssertTrue(picks.deal.found.direct)
    let offer = try XCTUnwrap(DeskHand(stories: [], account: picks.deal).offers.first)
    XCTAssertEqual(offer.title, "John 3:16")
    _ = try await picks.open(offer, copy: nil, from: finder)
    XCTAssertEqual(
      finder.made("actions/bible:openReading").first?["reference"] as? String, "John 3:16")
    XCTAssertEqual(finder.opened, ["passage1"])
  }

  func testReferenceIsATopicWhenTheDeskLooksInArticlesOnly() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("John 3"), from: finder)
    XCTAssertFalse(picks.deal.found.direct)
    XCTAssertFalse(finder.made("titleSearch:matchTitles").isEmpty)
  }

  func testPassagesAreNeverSavedOrRecorded() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("rest", .bible), from: finder)
    let card = picks.deal.cards[0]
    picks.record(.presented, card, to: finder)
    await picks.checkSaved(card, from: finder)
    XCTAssertEqual(finder.calls.count, 1)
  }

  func testNoteOpensItsPlace() async {
    let finder = finder()
    let picks = AccountPicks()
    await picks.load(ask("tea"), from: finder)
    let note = picks.deal.found.notes.first
    XCTAssertEqual(note?.caption, "Note · Tea and time")
    let url = note?.url.absoluteString ?? ""
    XCTAssertTrue(url.contains("/read/a?"))
    XCTAssertTrue(url.contains("note=n1"))
    XCTAssertTrue(url.contains("p=3"))
  }

  func testRefusalIsShownAndQuickMatchesStay() async {
    let finder = finder()
    finder.refusals["library:find"] = "Add an AI provider key in Account."
    let picks = AccountPicks()
    await picks.load(ask("tea"), from: finder)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["a"])
    XCTAssertEqual(picks.deal.found.trouble, "Add an AI provider key in Account.")
  }

  func testRestSaysWhatIsHappeningOnAFirstRun() async {
    let finder = Finder()
    finder.answers = [
      "sessions:getContinue": #"{"ready":true,"item":null}"#,
      "lovedArticles:getDueForReview": "[]",
      "home:counts": #"{"countsReady":true,"annotatedTotal":0,"waiting":0}"#,
      "feeds:list": "[]", "readwise:status": #"{"connected":false}"#,
    ]
    let rest = AccountAsk(owner: "reader", time: nil, topic: "", visit: 0)
    let picks = AccountPicks()
    await picks.load(rest, from: finder)
    XCTAssertEqual(picks.deal.rest, .empty)
    finder.answers["feeds:list"] = #"[{"_id":"f"}]"#
    await picks.recheck(from: finder)
    XCTAssertEqual(picks.deal.rest, .arriving)
    finder.answers["home:counts"] = #"{"countsReady":true,"annotatedTotal":8,"waiting":0}"#
    await picks.recheck(from: finder)
    XCTAssertEqual(picks.deal.rest, .finished)
    finder.answers["sessions:getContinue"] = #"{"ready":false,"item":null}"#
    await picks.recheck(from: finder)
    XCTAssertEqual(picks.deal.rest, .preparing)
  }
}
