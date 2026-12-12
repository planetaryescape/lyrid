import XCTest

@testable import Marginalia

@MainActor final class AccountLibraryTests: XCTestCase {
  private func decode<Value: Decodable>(_ type: Value.Type, _ json: String) throws -> Value {
    try JSONDecoder().decode(type, from: Data(json.utf8))
  }

  private func chapter(_ remoteID: String, owner: String? = "reader", part: String? = nil) -> Story
  {
    var story = Story(title: "The Book", paragraphs: ["Text"])
    story.remoteID = remoteID
    story.accountID = owner
    story.bookPart = part
    return story
  }

  private let outline = """
    {"outline":[{"title":"Opening","minutes":4},{"title":"Opening","minutes":6.0},
    {"title":"","minutes":3,"chapter":"Two"}],"summaries":["How it starts",null],
    "finishedThrough":0,"furthestUnit":1,"furthestScroll":40,"nextUnit":1}
    """

  func testUpNextSeparatesBooksFromArticlesAndKeepsTheCursor() throws {
    let page = try decode(
      PagedEntries<QueueEntry>.self,
      """
      {"page":[{"_id":"b1","title":"Novel","source":"Book · 12 parts","fromReader":false,"reading":true},
      {"_id":"a1","title":"Essay","source":"example.com","minutes":7,"fromReader":false,"reading":false},
      {"_id":"a2","title":"Paper","source":"PDF","minutes":9.0,"fromReader":false,"reading":false}],
      "isDone":false,"continueCursor":"next"}
      """
    ).rows(\.row)
    XCTAssertEqual(page.cursor, "next")
    XCTAssertEqual(page.rows.map(\.kind), [.book, .article, .article])
    XCTAssertEqual(
      page.rows.map(\.details),
      [["Book · 12 parts", "Reading"], ["example.com", "7 min"], ["PDF", "9 min"]])
  }

  func testKeptUploadMustBeCheckedForChapters() throws {
    let page = try decode(
      PagedEntries<KeptEntry>.self,
      """
      {"page":[{"_id":"s1","articleId":"b1","article":{"_id":"b1","title":"Novel","url":"upload:x","reading":false}},
      {"_id":"s2","articleId":"a1","article":{"_id":"a1","title":"Essay","url":"https://example.com/a",
      "author":"Ada","estimatedReadMinutes":5,"reading":true}}],"isDone":true,"continueCursor":"end"}
      """
    ).rows(\.row)
    XCTAssertNil(page.cursor)
    XCTAssertEqual(page.rows.map(\.id), ["b1", "a1"])
    XCTAssertEqual(page.rows.map(\.kind), [.unknown, .article])
    XCTAssertEqual(page.rows[1].details, ["Ada", "5 min", "Reading"])
  }

  func testFinishedAndSearchAcceptMissingDetails() throws {
    let impressions = try decode(
      [ImpressionEntry].self,
      """
      [{"_id":"i1","articleId":"a1","title":"Essay","rating":4,"tags":["calm","long"],"note":"Stayed"},
      {"_id":"i2","articleId":"a2","title":"Other","tags":[]}]
      """)
    XCTAssertEqual(impressions[0].row.rating, 4)
    XCTAssertEqual(impressions[0].row.details, ["calm, long"])
    XCTAssertEqual(impressions[0].row.note, "Stayed")
    XCTAssertNil(impressions[1].row.rating)

    let matches = try decode(
      [SearchEntry].self,
      """
      [{"articleId":"a1","title":"Essay","author":null,"source":null,"url":"upload:x","minutes":null,
      "status":"Up next"}]
      """)
    XCTAssertEqual(matches[0].row.details, ["Up next"])
    XCTAssertEqual(matches[0].row.kind, .unknown)
  }

  func testPageRequestsSendNullForTheFirstCursor() throws {
    let first = try JSONSerialization.data(
      withJSONObject: AccountShelf.options(8, after: nil), options: .sortedKeys)
    XCTAssertEqual(
      String(decoding: first, as: UTF8.self), #"{"paginationOpts":{"cursor":null,"numItems":8}}"#)
    let next = try JSONSerialization.data(
      withJSONObject: AccountShelf.options(8, after: "c"), options: .sortedKeys)
    XCTAssertEqual(
      String(decoding: next, as: UTF8.self), #"{"paginationOpts":{"cursor":"c","numItems":8}}"#)
  }

  func testShelfSkipsEmptyPagesAndRepeats() async {
    let pages: [String: ShelfPage] = [
      "": ShelfPage(rows: [], cursor: "1"),
      "1": ShelfPage(rows: [ShelfRow(id: "a", title: "A")], cursor: "2"),
      "2": ShelfPage(rows: [], cursor: "3"),
      "3": ShelfPage(rows: [ShelfRow(id: "a", title: "A"), ShelfRow(id: "b", title: "B")]),
    ]
    let fetch: ShelfList.Fetch = { pages[$0 ?? ""] ?? ShelfPage(rows: []) }
    let list = ShelfList()
    await list.reload(fetch)
    XCTAssertEqual(list.rows.map(\.id), ["a"])
    XCTAssertEqual(list.cursor, "2")
    await list.more(fetch)
    XCTAssertEqual(list.rows.map(\.id), ["a", "b"])
    XCTAssertNil(list.cursor)
  }

  func testFailedShelfRequestsKeepRowsAndCanRetry() async {
    var offline = false
    let fetch: ShelfList.Fetch = { cursor in
      if offline { throw ReaderError.service }
      return cursor == nil
        ? ShelfPage(rows: [ShelfRow(id: "a", title: "A")], cursor: "1")
        : ShelfPage(rows: [ShelfRow(id: "b", title: "B")])
    }
    let list = ShelfList()
    await list.reload(fetch)
    offline = true
    await list.more(fetch)
    XCTAssertEqual(list.pageFailure, ReaderError.service.localizedDescription)
    XCTAssertEqual(list.cursor, "1")
    await list.reload(fetch)
    XCTAssertEqual(list.failure, ReaderError.service.localizedDescription)
    XCTAssertEqual(list.rows.map(\.id), ["a"])
    XCTAssertFalse(list.reloading)
    offline = false
    await list.more(fetch)
    XCTAssertEqual(list.rows.map(\.id), ["a", "b"])
    XCTAssertNil(list.pageFailure)
  }

  func testOfflineCopiesGroupChaptersAndKeepAccountsApart() {
    let copies = OfflineCopies([
      chapter("b1?unit=2"), chapter("b1?unit=0"), chapter("b2?unit=1", owner: "other"),
      chapter("a1"), Story(title: "Local", paragraphs: ["Text"]),
    ])
    XCTAssertEqual(copies.chapters(of: "b1").keys.sorted(), [0, 2])
    XCTAssertNotNil(copies.copy(of: "a1", unit: nil))
    XCTAssertNil(copies.copy(of: "b1", unit: nil))
    XCTAssertEqual(
      copies.availability(of: ShelfRow(id: "b1", title: "")), "2 chapters offline")
    XCTAssertEqual(copies.availability(of: ShelfRow(id: "a1", title: "")), "Available offline")
    XCTAssertNil(copies.availability(of: ShelfRow(id: "a9", title: "")))
    XCTAssertEqual(copies.shelf(adding: [], owner: "reader").map(\.id), ["b1"])
    let remote = ShelfRow(id: "b1", title: "Remote", kind: .book)
    XCTAssertEqual(copies.shelf(adding: [remote], owner: "reader"), [remote])
  }

  func testOutlineShowsProgressContinuationsAndDownloads() throws {
    let book = try XCTUnwrap(decode(BookLookup.self, outline).book)
    XCTAssertEqual(book.nextUnit, 1)
    let chapters = Chapter.list(book, copies: [1: chapter("b1?unit=1")])
    XCTAssertEqual(chapters.map(\.title), ["Opening", "Opening (continued)", "Part 3"])
    XCTAssertEqual(chapters.map(\.summary), ["How it starts", nil, nil])
    XCTAssertEqual(chapters.map(\.details), [["4 min", "Read"], ["6 min"], ["3 min"]])
    XCTAssertEqual(chapters.map(\.downloaded), [false, true, false])
  }

  func testOrdinaryArticleHasNoOutline() throws {
    XCTAssertNil(try decode(BookLookup.self, "null").book)
  }

  func testDownloadedChaptersRemainWithoutTheOutline() {
    let chapters = Chapter.list(
      nil, copies: [4: chapter("b1?unit=4"), 1: chapter("b1?unit=1", part: "Second")])
    XCTAssertEqual(chapters.map(\.id), [1, 4])
    XCTAssertEqual(chapters.map(\.title), ["Second", "Part 5"])
    XCTAssertTrue(chapters.allSatisfy(\.downloaded))
  }

  func testOpeningFallsBackToTheCopyOnlyWhenTheAccountIsUnreachable() async throws {
    let copy = chapter("b1?unit=1")
    let fresh = chapter("b1?unit=1")
    var shown: [UUID] = []
    try await AccountCopy.open(
      "b1", unit: 1, signedIn: true, stories: [copy], read: { _, _ in fresh },
      show: { shown.append($0.id) })
    try await AccountCopy.open(
      "b1", unit: 1, signedIn: true, stories: [copy],
      read: { _, _ in throw ReaderError.service }, show: { shown.append($0.id) })
    try await AccountCopy.open(
      "b1", unit: 1, signedIn: false, stories: [copy], read: { _, _ in fresh },
      show: { shown.append($0.id) })
    XCTAssertEqual(shown, [fresh.id, copy.id, copy.id])

    for refusal in [ReaderError.licensed, .changed] {
      do {
        try await AccountCopy.open(
          "b1", unit: 1, signedIn: true, stories: [copy], read: { _, _ in throw refusal },
          show: { shown.append($0.id) })
        XCTFail("Expected \(refusal)")
      } catch { XCTAssertEqual(error as? ReaderError, refusal) }
    }
    do {
      try await AccountCopy.open(
        "b1", unit: 2, signedIn: false, stories: [copy], read: { _, _ in fresh },
        show: { shown.append($0.id) })
      XCTFail("Expected a sign-in failure")
    } catch { XCTAssertEqual(error as? ReaderError, .login) }
    XCTAssertEqual(shown.count, 3)
  }

  func testBookDownloadSkipsTextlessPartsAndResumesAfterFailure() async {
    let downloads = BookDownloads()
    var offline = true
    var saved: [Int] = []
    let read: @MainActor (Int) async throws -> Void = { unit in
      if unit == 0 { throw ReaderError.empty }
      if unit == 2 && offline { throw ReaderError.service }
      saved.append(unit)
    }
    downloads.start("b", units: [0, 1, 2, 3], owner: "reader", signedIn: { "reader" }, read: read)
    await downloads.wait(for: "b")
    XCTAssertEqual(saved, [1])
    XCTAssertEqual(downloads.jobs["b"]?.skipped, [0])
    XCTAssertEqual(downloads.jobs["b"]?.done, 2)
    XCTAssertEqual(downloads.jobs["b"]?.running, false)
    XCTAssertEqual(
      downloads.jobs["b"]?.failure, ReaderError.service.localizedDescription)

    offline = false
    downloads.start("b", units: [2, 3], owner: "reader", signedIn: { "reader" }, read: read)
    await downloads.wait(for: "b")
    XCTAssertEqual(saved, [1, 2, 3])
    XCTAssertNil(downloads.jobs["b"])
  }

  func testCancelledDownloadStopsAndCannotDisturbItsReplacement() async {
    let downloads = BookDownloads()
    let started = expectation(description: "started")
    var resume: CheckedContinuation<Void, Never>?
    var first: [Int] = []
    downloads.start("b", units: [0, 1], owner: "reader", signedIn: { "reader" }) { unit in
      first.append(unit)
      await withCheckedContinuation {
        resume = $0
        started.fulfill()
      }
    }
    await fulfillment(of: [started])
    XCTAssertEqual(downloads.jobs["b"]?.current, 0)
    downloads.cancel("b")
    XCTAssertNil(downloads.jobs["b"])

    var second: [Int] = []
    downloads.start("b", units: [5, 6], owner: "reader", signedIn: { "reader" }) { unit in
      second.append(unit)
      resume?.resume()
      resume = nil
      await Task.yield()
    }
    await downloads.wait(for: "b")
    XCTAssertEqual(first, [0])
    XCTAssertEqual(second, [5, 6])
    XCTAssertNil(downloads.jobs["b"])
  }

  func testDownloadQueuesChaptersOnceAndStopsWhenTheAccountChanges() async {
    let downloads = BookDownloads()
    var owner: String? = "reader"
    var saved: [Int] = []
    let read: @MainActor (Int) async throws -> Void = { unit in
      saved.append(unit)
      if unit == 2 { owner = "other" }
    }
    downloads.start("b", units: [0, 1], owner: "reader", signedIn: { owner }, read: read)
    downloads.start("b", units: [1, 2, 3], owner: "reader", signedIn: { owner }, read: read)
    XCTAssertEqual(downloads.jobs["b"]?.waiting, [0, 1, 2, 3])
    await downloads.wait(for: "b")
    XCTAssertEqual(saved, [0, 1, 2])
    XCTAssertNil(downloads.jobs["b"])

    owner = nil
    downloads.start("b", units: [3], owner: "reader", signedIn: { owner }, read: read)
    await downloads.wait(for: "b")
    XCTAssertEqual(saved, [0, 1, 2])
    XCTAssertNotNil(downloads.jobs["b"]?.failure)
  }
}
