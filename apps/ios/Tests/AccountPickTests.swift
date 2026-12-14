import XCTest

@testable import Marginalia

@MainActor private final class Desk: DeskSource {
  var owner: String? = "reader"
  var answers: [String: [String]] = [:]
  var delays: [String: Duration] = [:]
  var download: Result<Story, Error> = .failure(ReaderError.service)
  private(set) var calls: [(path: String, args: [String: Any])] = []
  private(set) var opened: [(article: String, unit: Int?)] = []

  func query<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try await answer(path, args)
  }

  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try await answer(path, args)
  }

  func invoke<T: Decodable>(_ kind: String, _ path: String, _ args: [String: Any]) async throws
    -> T
  { try await answer(path, args) }

  func readArticle(_ articleID: String, unit: Int?) async throws -> Story {
    opened.append((articleID, unit))
    return try download.get()
  }

  func made(_ path: String) -> [[String: Any]] { calls.filter { $0.path == path }.map(\.args) }

  private func answer<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    XCTAssertTrue(JSONSerialization.isValidJSONObject(args), path)
    calls.append((path, args))
    guard let next = answers[path]?.first else { throw ReaderError.service }
    if let count = answers[path]?.count, count > 1 { answers[path]?.removeFirst() }
    if let delay = delays[path] { try await Task.sleep(for: delay) }
    return try JSONDecoder().decode(T.self, from: Data(next.utf8))
  }
}

@MainActor final class AccountPickTests: XCTestCase {
  private let rest = AccountAsk(owner: "reader", time: nil, topic: "", visit: 0)
  private let ten = AccountAsk(owner: "reader", time: .ten, topic: "", visit: 1)

  private func story(_ title: String, _ minutes: Int, remoteID: String? = nil) -> Story {
    let paragraph = Array(repeating: "word", count: 210).joined(separator: " ")
    var story = Story(title: title, paragraphs: Array(repeating: paragraph, count: minutes))
    story.remoteID = remoteID
    if remoteID != nil { story.accountID = "reader" }
    return story
  }

  private func suggestion(
    _ id: String, _ minutes: Int, unit: Int? = nil, deferred: Bool = false
  ) -> String {
    let book = unit.map { #"{"unitIndex":\#($0),"unitTitle":"Part","started":true}"# } ?? "null"
    return """
      {"_id":"\(id)","title":"Article \(id)","url":"https://example.org/\(id)",
       "estimatedReadMinutes":\(minutes),"deferred":\(deferred),"reason":"Fits","book":\(book)}
      """
  }

  private func page(_ cards: [String], done: Bool, cursor: String = "next") -> String {
    #"{"page":[\#(cards.joined(separator: ","))],"isDone":\#(done),"continueCursor":"\#(cursor)"}"#
  }

  private func resume(_ percent: Int, minutes: String = "6", unit: Int? = nil) -> String {
    let part = unit.map {
      #","unitIndex":\#($0),"part":{"number":\#($0 + 1),"count":9,"title":"Tea","format":"pdf"}"#
    }
    return """
      {"ready":true,"item":{"article":{"_id":"a","title":"Article a"},
       "scrollPercent":\(percent),"remainingMinutes":\(minutes)\(part ?? "")}}
      """
  }

  private func settle(_ condition: () -> Bool) async throws {
    for _ in 0..<200 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertTrue(condition())
  }

  func testTimedPicksKeepServerOrderAndDropWhatDoesNotFit() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = [
      "[\(suggestion("b", 9)),\(suggestion("long", 12)),\(suggestion("a", 7, unit: 2))]"
    ]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    XCTAssertEqual(picks.deal.phase, .ready)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["b", "a?unit=2"])
    XCTAssertEqual(desk.made("suggestions:forWindow").first?["requestedMinutes"] as? Int, 10)
    XCTAssertTrue(desk.made("suggestions:moreForWindow").isEmpty)
  }

  func testEmptyWindowReadsEveryPageThenOffersTheShortest() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[\(suggestion("long", 22))]"]
    desk.answers["suggestions:moreForWindow"] = [
      page([], done: false, cursor: "second"), page([], done: true),
    ]
    desk.answers["suggestions:shortestUnread"] = [
      #"{"_id":"s","title":"Shortest","estimatedReadMinutes":14}"#
    ]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    let cursors = desk.made("suggestions:moreForWindow").map {
      ($0["paginationOpts"] as? [String: Any])?["cursor"]
    }
    XCTAssertEqual(cursors.count, 2)
    XCTAssertTrue(cursors.first.flatMap { $0 } is NSNull)
    XCTAssertEqual(cursors.last.flatMap { $0 } as? String, "second")
    let hand = DeskHand(stories: [story("Local", 18)], time: .ten, account: picks.deal)
    XCTAssertTrue(hand.offers.isEmpty)
    XCTAssertEqual(hand.longer?.id, "s")
    XCTAssertEqual(hand.longer?.reason, "The shortest is 14 min.")
  }

  func testEmptyAccountAcceptsNullShortest() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[]"]
    desk.answers["suggestions:moreForWindow"] = [page([], done: true)]
    desk.answers["suggestions:shortestUnread"] = ["null"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    XCTAssertEqual(picks.deal.phase, .ready)
    XCTAssertNil(picks.deal.shortest)
  }

  func testMoreAppendsUnseenCardsAndRecoversAfterAFailure() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[\(suggestion("a", 9))]"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    await picks.more(from: desk)
    XCTAssertTrue(picks.deal.stalled)
    XCTAssertTrue(picks.deal.more)
    desk.answers["suggestions:moreForWindow"] = [
      page([suggestion("a", 9), suggestion("b", 8)], done: true)
    ]
    await picks.more(from: desk)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["a", "b"])
    XCTAssertFalse(picks.deal.stalled)
    XCTAssertFalse(picks.deal.more)
  }

  func testFailureLeavesLocalOffers() async {
    let picks = AccountPicks()
    await picks.load(ten, from: Desk())
    XCTAssertEqual(picks.deal.phase, .failed)
    let local = story("Local", 8)
    let hand = DeskHand(stories: [local], time: .ten, account: picks.deal)
    XCTAssertEqual(hand.offers.map(\.story), [local.id])
  }

  func testSigningOutClearsAccountPicks() async {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    XCTAssertEqual(picks.deal.cards.count, 1)
    await picks.load(nil, from: desk)
    XCTAssertEqual(picks.deal, AccountDeal())
  }

  func testAnswerForAnotherAccountIsDropped() async throws {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    desk.delays["sessions:getContinue"] = .milliseconds(50)
    let picks = AccountPicks()
    let work = Task { await picks.load(rest, from: desk) }
    try await settle { !desk.calls.isEmpty }
    desk.owner = "someone else"
    await work.value
    XCTAssertTrue(picks.deal.cards.isEmpty)
  }

  func testSlowAccountStopsHoldingTheDesk() async throws {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    desk.delays["sessions:getContinue"] = .milliseconds(300)
    let picks = AccountPicks()
    let work = Task { await picks.load(rest, from: desk, patience: .milliseconds(10)) }
    try await settle { picks.deal.phase == .slow }
    await work.value
    XCTAssertEqual(picks.deal.phase, .ready)
  }

  func testContinueSharesTheLocalCopyAndKeepsFurtherOfflineProgress() async {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    var copy = story("Article a", 10, remoteID: "a")
    copy.position = 7
    let further = DeskHand(stories: [copy], account: picks.deal)
    XCTAssertEqual(further.offers.count, 1)
    XCTAssertEqual(further.offers.first?.story, copy.id)
    XCTAssertEqual(further.offers.first?.minutes, 3)
    XCTAssertEqual(further.offers.first?.progress ?? 0, 0.7, accuracy: 0.001)
    XCTAssertEqual(further.offers.first?.ahead, false)

    copy.position = 1
    let behind = DeskHand(stories: [copy], account: picks.deal)
    XCTAssertEqual(behind.offers.first?.ahead, true)
    XCTAssertEqual(behind.offers.first?.minutes, 6)
  }

  func testLegacyImportDoesNotReplaceConnectedArticle() async throws {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    var legacy = story("Tea", 10, remoteID: "a")
    legacy.accountID = nil
    let offer = try XCTUnwrap(DeskHand(stories: [legacy], account: picks.deal).offers.first)
    XCTAssertNil(offer.story)
    XCTAssertEqual(offer.card?.article, "a")
  }

  func testReviewOnlyWhenNoReadingIsInProgress() async {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [#"{"ready":true,"item":null}"#]
    desk.answers["lovedArticles:getDueForReview"] = [
      #"[{"articleId":"a","article":{"title":"Tea"},"daysSinceLastRead":40}]"#
    ]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    XCTAssertEqual(picks.deal.revisit?.article.title, "Tea")
    XCTAssertTrue(picks.deal.cards.isEmpty)
  }

  func testContinueNamesTheBookPart() async {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(0, minutes: "null", unit: 3)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    XCTAssertEqual(picks.deal.cards.first?.key, "a?unit=3")
    XCTAssertEqual(picks.deal.cards.first?.reason, "Pick up at part 4 of 9.")
    XCTAssertNil(picks.deal.cards.first?.minutes)
  }

  func testLastLocalReadStaysFirstAtRest() async {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    var reading = story("Reading", 10)
    reading.position = 2
    let newest = story("Newest", 5)
    let stories = [newest, reading]
    let chosen = DeskHand(
      stories: stories, lastRead: reading.id.uuidString, account: picks.deal)
    XCTAssertEqual(chosen.offers.map(\.id), [reading.id.uuidString, "a", newest.id.uuidString])
    let idle = DeskHand(stories: stories, account: picks.deal)
    XCTAssertEqual(idle.offers.first?.id, "a")
  }

  func testLateAccountPicksFollowTheOfferOnScreen() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[\(suggestion("a", 9))]"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    let stories = [story("First", 10), story("Second", 8)]
    let hand = DeskHand(stories: stories, time: .ten, account: picks.deal, lead: 1)
    XCTAssertEqual(
      hand.offers.map(\.id), [stories[0].id.uuidString, "a", stories[1].id.uuidString])
  }

  func testArticleFinishedOfflineIsNotOfferedAgain() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[\(suggestion("a", 9)),\(suggestion("b", 8))]"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    var finished = story("Article a", 9, remoteID: "a")
    finished.finished = true
    let hand = DeskHand(stories: [finished], time: .ten, account: picks.deal)
    XCTAssertEqual(hand.offers.map(\.id), ["b"])
  }

  func testTopicKeepsStrongTitlesUnreadMatchesAndTheTimeLimit() async {
    func match(_ id: String, _ title: String, _ minutes: String, _ status: String = "Up next")
      -> String
    {
      #"{"articleId":"\#(id)","title":"\#(title)","author":null,"source":"example.org","url":"https://example.org/\#(id)","minutes":\#(minutes),"status":"\#(status)"}"#
    }
    let desk = Desk()
    desk.answers["titleSearch:matchTitles"] = [
      "[\(match("a", "Tea and time", "6")),\(match("weak", "Trains", "5")),"
        + "\(match("read", "Tea again", "4", "Finished")),\(match("long", "Tea at length", "25"))]"
    ]
    desk.answers["titleSearch:matchText"] = [
      "[\(match("a", "Tea and time", "6")),\(match("b", "Kitchens", "8")),"
        + "\(match("unknown", "Cups", "null"))]"
    ]
    let picks = AccountPicks()
    await picks.load(
      AccountAsk(owner: "reader", time: .ten, topic: "tea", visit: 1), from: desk)
    XCTAssertEqual(picks.deal.cards.map(\.key), ["a", "b"])
    XCTAssertEqual(picks.deal.cards.map(\.role), [.topic, .topic])
  }

  func testOpenPassesTheUnitAndUsesTheCopyWhenTheAccountFails() async throws {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(50, unit: 3)]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    let copy = story("Article a", 10, remoteID: "a?unit=3")
    let offer = try XCTUnwrap(DeskHand(stories: [copy], account: picks.deal).offers.first)
    let opened = try await picks.open(offer, copy: copy, from: desk)
    XCTAssertEqual(opened.id, copy.id)
    XCTAssertEqual(desk.opened.first?.article, "a")
    XCTAssertEqual(desk.opened.first?.unit, 3)

    let remote = try XCTUnwrap(DeskHand(stories: [], account: picks.deal).offers.first)
    do {
      _ = try await picks.open(remote, copy: nil, from: desk)
      XCTFail("A failed download must not open")
    } catch { XCTAssertEqual(error as? ReaderError, .service) }
  }

  func testLocalCopyOpensWithoutTheAccount() async throws {
    let copy = story("Copy", 5)
    let offer = try XCTUnwrap(DeskHand(stories: [copy]).offers.first)
    let desk = Desk()
    let opened = try await AccountPicks().open(offer, copy: copy, from: desk)
    XCTAssertEqual(opened.id, copy.id)
    XCTAssertTrue(desk.opened.isEmpty)
  }

  func testFailedSaveReturnsToItsEarlierState() async throws {
    let desk = Desk()
    desk.answers["sessions:getContinue"] = [resume(40)]
    desk.answers["savedArticles:isSaved"] = ["false"]
    let picks = AccountPicks()
    await picks.load(rest, from: desk)
    let card = try XCTUnwrap(picks.deal.cards.first)
    await picks.checkSaved(card, from: desk)
    do {
      try await picks.save(true, card, to: desk)
      XCTFail("The save must fail")
    } catch {}
    XCTAssertEqual(picks.saved["a"], false)
    desk.answers["savedArticles:save"] = [#""saved""#]
    try await picks.save(true, card, to: desk)
    XCTAssertEqual(picks.saved["a"], true)
    XCTAssertTrue(picks.saving.isEmpty)
  }

  func testOpenIsRecordedInTheSessionForTheChosenTime() async throws {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = ["[\(suggestion("a", 9))]"]
    desk.answers["sessions:create"] = [#""session""#]
    desk.answers["sessions:recordInteraction"] = ["null"]
    desk.answers["sessions:updateStatus"] = ["null"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    let card = try XCTUnwrap(picks.deal.cards.first)
    picks.record(.presented, card, to: desk)
    picks.record(.presented, card, to: desk)
    picks.record(.opened, card, to: desk)
    try await settle { !desk.made("sessions:updateStatus").isEmpty }
    XCTAssertEqual(desk.made("sessions:create").count, 1)
    let sent = desk.made("sessions:recordInteraction")
    XCTAssertEqual(sent.compactMap { $0["action"] as? String }.sorted(), ["opened", "presented"])
    XCTAssertEqual(sent.compactMap { $0["sessionId"] as? String }, ["session", "session"])
  }

  func testLongArticlesArePreparedOnce() async {
    let desk = Desk()
    desk.answers["suggestions:forWindow"] = [
      "[\(suggestion("a", 9, deferred: true)),\(suggestion("b", 8))]"
    ]
    desk.answers["articles:annotateAhead"] = ["1"]
    let picks = AccountPicks()
    await picks.load(ten, from: desk)
    await picks.prepare(picks.deal.cards, with: desk)
    await picks.prepare(picks.deal.cards, with: desk)
    XCTAssertEqual(
      desk.made("articles:annotateAhead").map { $0["articleIds"] as? [String] }, [["a"]])
  }
}
