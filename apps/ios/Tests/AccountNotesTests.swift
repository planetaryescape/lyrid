import XCTest

@testable import Marginalia

@MainActor final class AccountNotesTests: XCTestCase {
  private let notesPath = "userNotes:listPreviews"
  private let answersPath = "companionThreads:listKeptPreviews"
  private let marksPath = "highlights:listMine"
  private let headersPath = "articleMetadata:headers"

  func testOwnWordsLeadEachArticleAndNewestActivityLeadsThePage() async {
    let source = StubNotes()
    source.replies = [
      notesPath: [
        page([note("n2", "a", made: 3), note("n1", "a", made: 2), note("n3", "b", made: 1)])
      ],
      answersPath: [page([answer("k1", "a", kept: 1)])],
      marksPath: [page([mark("m1", "a", made: 0), mark("m2", "c", made: 9)])],
      headersPath: [headers(["a", "b", "c"])],
    ]
    let notebook = Notebook(source: source)
    await notebook.refresh()
    XCTAssertEqual(notebook.groups.map(\.article), ["c", "a", "b"])
    XCTAssertEqual(notebook.groups[1].items.map(\.id), ["n1", "n2", "m1", "k1"])
    XCTAssertEqual(notebook.headers["b"]?.article?.title, "Title b")
    XCTAssertFalse(notebook.hasMore)
    XCTAssertNil(notebook.failure)
  }

  func testShowMoreContinuesOnlyUnfinishedCollections() async throws {
    let source = StubNotes()
    source.replies = [
      notesPath: [
        page([note("n1", "a", made: 1)], next: "after-n1"), page([note("n2", "b", made: 2)]),
      ],
      answersPath: [page([])],
      marksPath: [page([])],
      headersPath: [headers(["a"]), headers(["b"])],
    ]
    let notebook = Notebook(source: source)
    await notebook.refresh()
    XCTAssertTrue(notebook.hasMore)
    await notebook.more()
    XCTAssertEqual(notebook.groups.map(\.article), ["b", "a"])
    XCTAssertFalse(notebook.hasMore)
    XCTAssertEqual(source.calls.filter { $0.path == marksPath }.count, 1)
    let cursors = source.calls.filter { $0.path == notesPath }.map {
      ($0.args["paginationOpts"] as? [String: Any])?["cursor"]
    }
    XCTAssertEqual(cursors.count, 2)
    XCTAssertTrue(cursors.first.flatMap { $0 } is NSNull)
    XCTAssertEqual(cursors.last.flatMap { $0 } as? String, "after-n1")
    XCTAssertEqual(
      source.calls.filter { $0.path == headersPath }.last?.args["articleIds"] as? [String], ["b"])
  }

  func testArticleHeadersAreAskedForEightAtATime() async {
    let source = StubNotes()
    let ids = (0..<17).map { "a" + String($0) }
    source.replies = [
      notesPath: [page(ids.enumerated().map { note("n" + $1, $1, made: $0) })],
      answersPath: [page([])],
      marksPath: [page([])],
      headersPath: [headers(ids), headers([]), headers([])],
    ]
    let notebook = Notebook(source: source)
    await notebook.refresh()
    let asked = source.calls.filter { $0.path == headersPath }.compactMap {
      $0.args["articleIds"] as? [String]
    }
    XCTAssertEqual(asked.map(\.count), [8, 8, 1])
    XCTAssertEqual(Set(asked.flatMap { $0 }), Set(ids))
  }

  func testFailedRefreshKeepsTheNotesOnScreen() async {
    let source = StubNotes()
    source.replies = single()
    let notebook = Notebook(source: source)
    await notebook.refresh()
    await notebook.refresh()
    XCTAssertEqual(notebook.groups.flatMap(\.items).map(\.id), ["n1"])
    XCTAssertEqual(notebook.failure, .loading)
    source.replies = single()
    await notebook.retry()
    XCTAssertNil(notebook.failure)
  }

  func testFailedDeleteKeepsTheNoteUntilRetrySucceeds() async throws {
    let source = StubNotes()
    source.replies = single()
    let notebook = Notebook(source: source)
    await notebook.refresh()
    let item = try XCTUnwrap(notebook.groups.first?.items.first)
    await notebook.delete(item)
    XCTAssertEqual(notebook.groups.flatMap(\.items), [item])
    XCTAssertEqual(notebook.failure, .deleting(item))
    source.replies["userNotes:remove"] = ["null"]
    await notebook.retry()
    XCTAssertTrue(notebook.groups.isEmpty)
    XCTAssertNil(notebook.failure)
    XCTAssertEqual(source.calls.last?.args["noteId"] as? String, "n1")
  }

  func testSearchMatchesLoadedAnswersAndAddsOlderNotesOnce() async {
    let source = StubNotes()
    source.replies = [
      notesPath: [page([note("n1", "a", made: 1, text: "Slow software")])],
      answersPath: [page([answer("k1", "b", kept: 2, question: "Why is software slow?")])],
      marksPath: [page([])],
      headersPath: [headers(["a", "b"])],
      "notesSearch:find": ["[" + hit("n1", "a") + "," + hit("old", "c") + "]"],
    ]
    let notebook = Notebook(source: source)
    await notebook.refresh()
    await notebook.search(" slow soft ")
    let groups = notebook.groups(matching: " slow soft ")
    XCTAssertEqual(groups.flatMap(\.items).map(\.id), ["k1", "n1"])
    XCTAssertEqual(notebook.hits(for: "slow soft", beyond: groups).map(\.id), ["old"])
    XCTAssertTrue(notebook.hits(for: "another search", beyond: []).isEmpty)
    XCTAssertTrue(notebook.groups(matching: "absent").isEmpty)
    XCTAssertEqual(source.calls.last?.args["query"] as? String, "slow soft")
    notebook.dropHits(in: ["c"])
    XCTAssertTrue(notebook.hits(for: "slow soft", beyond: groups).isEmpty)
  }

  func testOneLetterDoesNotSearchTheAccount() async {
    let source = StubNotes()
    let notebook = Notebook(source: source)
    await notebook.search("s")
    XCTAssertTrue(source.calls.isEmpty)
    XCTAssertFalse(notebook.searchFailed)
  }

  func testMissingTranscriptIsNotAFailure() async throws {
    let source = StubNotes()
    source.replies = [
      answersPath: [page([answer("k1", "a", kept: 1)])],
      notesPath: [page([])], marksPath: [page([])], headersPath: [headers(["a"])],
      "companionThreads:getBody": ["null"],
    ]
    let notebook = Notebook(source: source)
    await notebook.refresh()
    let kept = try XCTUnwrap(notebook.answers.rows.first)
    let body = try await notebook.transcript(of: kept)
    XCTAssertNil(body)
    XCTAssertEqual(source.calls.last?.args["threadId"] as? String, "k1")
  }

  func testRepeatedQuoteOpensTheOccurrenceNearestItsParagraph() {
    let story = Story(
      title: "Essay", paragraphs: ["Work takes time.", "A pause.", "Again, work takes  time."])
    XCTAssertEqual(Notebook.Place(article: "a", quote: "work takes time").index(in: story), 0)
    XCTAssertEqual(
      Notebook.Place(article: "a", quote: "work takes time", paragraph: 3).index(in: story), 2)
  }

  func testBrowserNoteStaysWithTheMarkedCopyAndOpensFromNotes() async throws {
    let data = Data("""
      {"_id":"n","articleId":"a","selectedText":"the bell","contentPlain":"Before dawn.",
       "highlightId":"m","paragraphIndex":1,"occurrence":1,"createdAt":1,"updatedAt":1}
      """.utf8)
    let note = try JSONDecoder().decode(AccountNote.self, from: data)
    let preview = try JSONDecoder().decode(Notebook.Note.self, from: data)
    var story = Story(
      title: "Ferry", paragraphs: ["We heard the bell.", "A pause.", "First the bell, then the bell again."])
    story.pageSource = PageSource(
      sourceId: "a", paragraphWords: [4, 7], nativeIndices: [0, 2], coverage: "",
      timeZone: "UTC", goalWords: nil, pendingGoalDay: nil, pendingGoalWords: nil)
    var state = ReaderSync(article: "a")
    state.noteRows = [note]
    story.sync = state
    XCTAssertEqual(story.accountNotes(at: 2), [note])
    XCTAssertTrue(story.accountNotes(at: 0).isEmpty)
    XCTAssertEqual(story.landmarks, [2])
    let link = Notebook.Item.note(preview).place
    XCTAssertEqual(link.note, "n")
    XCTAssertEqual(link.index(in: story), 2)
    let row = AccountMark(
      _id: "m", text: note.selectedText, paragraphIndex: note.paragraphIndex, kind: "highlight",
      occurrence: note.occurrence)
    try await AccountReader().exchangeInk(&story, state: &state, rows: [row])
    XCTAssertEqual(story.strokes(2).first?.offset, 21)
    XCTAssertEqual(story.accountNotes(at: 2), [note])
    XCTAssertTrue(story.articleNotes.isEmpty)
    let restored = try JSONDecoder().decode(Story.self, from: JSONEncoder().encode(story))
    XCTAssertEqual(restored.accountNotes(at: 2), [note])
  }

  func testQuoteAcrossParagraphsOpensWhereItStarts() {
    let story = Story(title: "Essay", paragraphs: ["Start.", "One two", "three four."])
    XCTAssertEqual(Notebook.Place(article: "a", quote: "two\n\nthree").index(in: story), 1)
  }

  func testMissingQuoteFallsBackToItsParagraphThenTheReadingPlace() {
    var story = Story(title: "Essay", paragraphs: ["One", "Two", "Three"])
    story.position = 1
    XCTAssertEqual(
      Notebook.Place(article: "a", quote: "gone", paragraph: 2).index(in: story), 2)
    XCTAssertEqual(
      Notebook.Place(article: "a", quote: "gone", paragraph: 9).index(in: story), 1)
    XCTAssertEqual(Notebook.Place(article: "a").index(in: story), 1)
  }

  func testAccountLinkKeepsTheExactPassage() throws {
    let place = Notebook.Place(
      article: "book", quote: "1 + 1 = 2 & more", paragraph: 4, unit: 2, note: "n1")
    let parts = try XCTUnwrap(URLComponents(url: place.url, resolvingAgainstBaseURL: false))
    XCTAssertEqual(parts.path, "/read/book")
    XCTAssertEqual(
      parts.percentEncodedQuery, "unit=2&quote=1%20%2B%201%20%3D%202%20%26%20more&p=4&note=n1")
    XCTAssertEqual(
      Notebook.Place(article: "book").url.absoluteString, "https://reader.bhekani.com/read/book")
  }

  private func single() -> [String: [String]] {
    [
      notesPath: [page([note("n1", "a", made: 1)])], answersPath: [page([])],
      marksPath: [page([])], headersPath: [headers(["a"])],
    ]
  }

  private func page(_ rows: [String], next: String? = nil) -> String {
    """
    {"page":[\(rows.joined(separator: ","))],"isDone":\(next == nil),"continueCursor":"\(next ?? "end")"}
    """
  }

  private func note(_ id: String, _ article: String, made: Int, text: String = "Mine") -> String {
    """
    {"_id":"\(id)","articleId":"\(article)","selectedText":"A line","contentPlain":"\(text)","createdAt":\(made),"updatedAt":\(made).0}
    """
  }

  private func mark(_ id: String, _ article: String, made: Int) -> String {
    """
    {"_id":"\(id)","articleId":"\(article)","kind":"highlight","text":"Marked","paragraphIndex":2.0,"createdAt":\(made)}
    """
  }

  private func answer(_ id: String, _ article: String, kept: Int, question: String = "Why?")
    -> String
  {
    """
    {"_id":"\(id)","articleId":"\(article)","mode":"ask","selection":"A line","question":"\(question)","preview":"Because","keptAt":\(kept),"updatedAt":0}
    """
  }

  private func headers(_ articles: [String]) -> String {
    let rows = articles.map {
      """
      {"articleId":"\($0)","article":{"title":"Title \($0)","url":"https://example.com/\($0)"}}
      """
    }
    return "[" + rows.joined(separator: ",") + "]"
  }

  private func hit(_ id: String, _ article: String) -> String {
    """
    {"kind":"note","id":"\(id)","articleId":"\(article)","articleTitle":"Title","text":"Slow software","quote":"A line"}
    """
  }
}

@MainActor private final class StubNotes: NotesSource {
  var replies: [String: [String]] = [:]
  private(set) var calls: [(path: String, args: [String: Any])] = []

  func query<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    calls.append((path, args))
    guard var waiting = replies[path], !waiting.isEmpty else { throw ReaderError.service }
    let reply = waiting.removeFirst()
    replies[path] = waiting
    return try JSONDecoder().decode(T.self, from: Data(reply.utf8))
  }

  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try await query(path, args)
  }
}
