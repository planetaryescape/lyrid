import XCTest

@testable import Marginalia

@MainActor final class ShelfWorkflowTests: XCTestCase {
  private func reader() -> AccountReader {
    let account = AccountReader()
    account.owner = "owner"
    return account
  }

  func testTopicLinksPreservePunctuationAndExcludeOtherSites() throws {
    let url = try XCTUnwrap(URL(string: "https://reader.bhekani.com/library?topic=A%2BB%20%26%20C"))
    let topic = try XCTUnwrap(LibraryRequest(url))
    XCTAssertEqual(topic.text, "A+B & C")
    XCTAssertTrue(topic.tagged)
    XCTAssertFalse(
      try XCTUnwrap(LibraryRequest(URL(string: "https://reader.bhekani.com/library?q=Time")!))
        .tagged)
    XCTAssertNil(LibraryRequest(URL(string: "https://example.com/library?q=Time")!))
    XCTAssertNil(LibraryRequest(URL(string: "https://reader.bhekani.com/library?shelf=other")!))
  }

  func testTopicMatchesSupplementDirectHitsWithoutRepeatingAnAddress() async {
    let account = reader()
    account.transport = { kind, path, args in
      switch path {
      case "titleSearch:matchTitles":
        return Data(#"[{"articleId":"a","title":"A","url":"https://example.com/a"}]"#.utf8)
      case "titleSearch:matchText":
        return Data(#"[{"articleId":"b","title":"Copy","url":"https://example.com/a"}]"#.utf8)
      case "library:find":
        XCTAssertEqual(kind, "action")
        XCTAssertEqual(args["question"] as? String, "Tea")
        return Data(
          #"{"matches":[{"articleId":"a","title":"A"},{"articleId":"c","title":"C","status":"Reading"}],"more":true}"#
            .utf8)
      default: throw ReaderError.service
      }
    }
    let search = ShelfSearch()
    await search.find("Tea", owner: "owner", from: account)
    XCTAssertEqual(search.rows.map(\.id), ["a", "c"])
    XCTAssertTrue(search.partial)
    XCTAssertFalse(search.failed)
  }

  func testFailedTopicSearchKeepsTextMatches() async {
    let account = reader()
    account.transport = { _, path, _ in
      guard path == "titleSearch:matchText" else { throw ReaderError.service }
      return Data(#"[{"articleId":"tea","title":"Leaves"}]"#.utf8)
    }
    let search = ShelfSearch()
    await search.find("Tea", owner: "owner", from: account)
    XCTAssertEqual(search.rows.map(\.title), ["Leaves"])
    XCTAssertTrue(search.failed)
    XCTAssertFalse(search.searching)
  }

  func testExactTopicRequestsTheNextPage() async throws {
    let account = reader()
    account.transport = { _, path, args in
      XCTAssertEqual(path, "tags:articlesForTopic")
      XCTAssertEqual(args["topic"] as? String, "Tea")
      XCTAssertEqual((args["paginationOpts"] as? [String: Any])?["cursor"] as? String, "next")
      return Data(
        #"{"page":[{"_id":"t","title":"Tea","url":"upload:1","uploaded":true,"minutes":4,"reading":false,"finished":true,"annotating":false}],"isDone":true,"continueCursor":""}"#
          .utf8)
    }
    let page = try await TaggedEntry.page("Tea", after: "next", from: account)
    XCTAssertNil(page.cursor)
    XCTAssertEqual(page.rows.first?.details, ["PDF", "4 min", "Finished"])
  }

  func testOpenAndRemovePassageUseTheCurrentEditionAndKeepID() async throws {
    let account = reader()
    let passages = SavedPassages()
    account.transport = { _, path, args in
      switch path {
      case "scriptureKeeps:page":
        return Data(
          #"{"page":[{"_id":"k","reference":"John 1","estimatedReadMinutes":3,"origins":[{"sourceReference":"John 2","reason":"Water","sourceArticleId":null}]}],"isDone":true,"continueCursor":""}"#
            .utf8)
      case "actions/bible:openReading":
        XCTAssertEqual(args["reference"] as? String, "John 1")
        XCTAssertEqual(args.count, 1)
        return Data(#""article""#.utf8)
      case "scriptureKeeps:remove":
        XCTAssertEqual(args["keepId"] as? String, "k")
        return Data("null".utf8)
      default: throw ReaderError.service
      }
    }
    await passages.load("owner", from: account)
    let item = try XCTUnwrap(passages.items.first)
    XCTAssertNil(item.origins.first?.sourceArticleId)
    var target: URL?
    await passages.act(item, removing: false, owner: "owner", using: account) { target = $0 }
    XCTAssertEqual(target?.path, "/read/article")
    await passages.act(item, removing: true, owner: "owner", using: account) { _ in XCTFail() }
    XCTAssertTrue(passages.items.isEmpty)
    XCTAssertNil(passages.actionError)
  }

  func testFailedRemovalKeepsPassageAndAccountChangePreventsRetry() async throws {
    let account = reader()
    let passages = SavedPassages()
    var writes = 0
    account.transport = { _, path, _ in
      if path == "scriptureKeeps:page" {
        return Data(
          #"{"page":[{"_id":"k","reference":"John 1","estimatedReadMinutes":3,"origins":[]}],"isDone":true,"continueCursor":""}"#
            .utf8)
      }
      writes += 1
      throw ReaderError.service
    }
    await passages.load("owner", from: account)
    let item = try XCTUnwrap(passages.items.first)
    await passages.act(item, removing: true, owner: "owner", using: account) { _ in XCTFail() }
    XCTAssertNotNil(passages.actionError)
    XCTAssertEqual(passages.items, [item])
    account.owner = "other"
    await passages.act(item, removing: true, owner: "owner", using: account) { _ in XCTFail() }
    XCTAssertEqual(writes, 1)
  }

  func testArchiveUndoPreservesReadingAndListeningPositions() {
    var copy = Story(
      title: "A", paragraphs: ["First", "Second"], sync: ReaderSync(article: "a", position: 1),
      position: 1, audioPosition: 1)
    ShelfAction.archive.update(&copy)
    XCTAssertTrue(copy.finished)
    XCTAssertEqual(copy.sync?.finished, true)
    ShelfAction.restore(reset: false).update(&copy)
    XCTAssertFalse(copy.finished)
    XCTAssertEqual(copy.position, 1)
    XCTAssertEqual(copy.audioPosition, 1)
    XCTAssertEqual(copy.sync?.pending(copy), false)
    ShelfAction.restore(reset: true).update(&copy)
    XCTAssertEqual(copy.position, 0)
    XCTAssertEqual(copy.audioPosition, 0)
    XCTAssertEqual(copy.sync?.ignoreOldPlace, true)
  }

  func testArchiveAndRestoreUseTheServerDecisionEvenAfterALostReply() async throws {
    let account = reader()
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let library = Library(directory: folder)
    library.activate("owner")
    let chapter = Story(
      title: "Part 2", paragraphs: ["First", "Second", "Third"], accountID: "owner",
      sync: ReaderSync(article: "book", unit: 1, position: 1), position: 1, audioPosition: 1)
    try library.add(chapter)
    var calls = [String]()
    account.transport = { _, path, args in
      calls.append(path)
      if path == "articles:archive" {
        return Data(#"{"changed":false,"finishedAt":17}"#.utf8)
      }
      XCTAssertEqual(args["expectedFinishedAt"] as? Double, 17)
      return Data(
        #"{"changed":false,"resetChapters":true,"progress":{"unit":1,"paragraph":2}}"#.utf8)
    }
    let stamp = try await ShelfAction.archive.apply(
      "book", owner: "owner", account: account, library: library)
    XCTAssertNil(stamp)
    try await ShelfAction.restore(reset: true).apply(
      "book", owner: "owner", account: account, library: library, expectedFinishedAt: 17)
    XCTAssertEqual(calls, ["articles:archive", "articles:restore"])
    XCTAssertEqual(library.stories.first?.position, 2)
    XCTAssertEqual(library.stories.first?.audioPosition, 0)
    library.stories[0].position = 1
    try await ShelfAction.restore(reset: true).apply(
      "book", owner: "owner", account: account, library: library, expectedFinishedAt: 17)
    XCTAssertEqual(library.stories.first?.position, 1)
  }

  func testMarkingABookUnreadAlsoResetsItsStoredCopy() async throws {
    let account = reader()
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    func chapter(finished: Bool) -> Story {
      Story(
        title: "Part 2", paragraphs: ["First", "Second", "Third"], remoteID: "book?unit=1",
        accountID: "owner", sync: ReaderSync(article: "book", unit: 1, finished: finished),
        position: 2, finished: finished)
    }
    try StoryStore(directory: folder).commit([chapter(finished: false), chapter(finished: true)])
    let library = Library(directory: folder)
    library.activate("owner")
    XCTAssertEqual(library.twins.count, 1)
    account.transport = { _, _, _ in Data(#"{"changed":true,"resetChapters":true}"#.utf8) }
    try await ShelfAction.restore(reset: true).apply(
      "book", owner: "owner", account: account, library: library)
    library.swapTwin(of: library.stories[0].id)
    XCTAssertFalse(library.stories[0].finished)
    XCTAssertEqual(library.stories[0].position, 0)
  }

  func testBookArchiveAndRestoreKeepChapterProgressUntilReadThrough() {
    var copy = Story(
      title: "Part 2", paragraphs: ["First", "Second"],
      sync: ReaderSync(article: "book", unit: 1, position: 1), position: 1, audioPosition: 1)
    ShelfAction.archive.update(&copy)
    XCTAssertFalse(copy.finished)
    copy.finished = true
    copy.sync?.finished = true
    ShelfAction.restore(reset: true).update(&copy)
    XCTAssertTrue(copy.finished)
    XCTAssertEqual(copy.position, 1)
    XCTAssertEqual(copy.audioPosition, 1)
    ShelfAction.restore(reset: true).update(&copy, resetChapters: true)
    XCTAssertFalse(copy.finished)
    XCTAssertEqual(copy.position, 0)
    XCTAssertEqual(copy.audioPosition, 0)
    XCTAssertEqual(copy.sync?.pending(copy), false)
  }

  func testMembershipReflectsOtherShelvesAndPendingLocalChanges() async throws {
    let account = reader()
    account.transport = { _, path, _ in
      switch path {
      case "readerBootstrap:get":
        return Data(#"{"article":{"_id":"a","title":"A","finishedAt":1},"isBook":false}"#.utf8)
      case "lovedArticles:isLoved": return Data("true".utf8)
      case "savedArticles:isSaved": return Data("false".utf8)
      default: throw ReaderError.service
      }
    }
    let copy = Story(
      title: "A", paragraphs: ["A"], accountID: "owner", sync: ReaderSync(article: "a"), saved: true
    )
    let result = try await ShelfMembership.read(
      "a", owner: "owner", account: account, stories: [copy])
    XCTAssertTrue(result.saved)
    XCTAssertTrue(result.loved)
    XCTAssertTrue(result.archived)
  }
}
