import XCTest

@testable import Marginalia

@MainActor final class ReadingSyncTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader()
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    try FileManager.default.removeItem(at: folder)
  }

  func testReadingTimeExcludesIdleAndSuspendedIntervals() {
    let start = Date(timeIntervalSince1970: 1000)
    var time = ReadingTime(id: UUID(), start: start, end: start)
    for seconds in [2.0, 89, 93, 95] {
      time.tick(at: start.addingTimeInterval(seconds), lastActivity: start, listening: false)
    }
    XCTAssertEqual(time.visible, 8000)
    XCTAssertEqual(time.active, 3000)
    time.tick(at: start.addingTimeInterval(97), lastActivity: start, listening: true)
    XCTAssertEqual(time.active, 5000)
  }

  func testChangesSurviveRestartAndOnlyGoToTheirOwner() async throws {
    var story = Story(
      title: "Tea", paragraphs: ["Start", "Middle", "End"], remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article"))
    story.notes[1] = "<Tea & water>"
    story.position = 1
    story.marks = [0]
    story.keptAnswers = [2: "An answer"]
    story.reflection = "Write this down."
    story.rating = 4
    story.favorite = true
    story.saved = true
    try library.add(story)
    try library.add(Story(title: "Private", paragraphs: ["Hi"], notes: [0: "private"]))
    library = Library(directory: folder)
    reader.library = library
    reader.connected("b")
    XCTAssertEqual(library.stories.map(\.title), ["Private"])
    var calls = [String]()
    reader.transport = { kind, path, args in
      if kind == "query" { return Data((path == "impressions:getByArticle" ? "null" : "[]").utf8) }
      calls.append(path)
      XCTAssertEqual(args["articleId"] as? String, "article")
      if path == "userNotes:create" {
        XCTAssertEqual(args["content"] as? String, "<p>&lt;Tea &amp; water&gt;</p>")
        XCTAssertEqual(args["selectedText"] as? String, "Middle")
      }
      if path == "readingActivity:checkpoint" {
        XCTAssertEqual(args["paragraphIndex"] as? Int, 1)
        XCTAssertEqual(args["finished"] as? Bool, false)
      }
      return Data("\"saved\"".utf8)
    }
    await reader.flush()
    XCTAssertTrue(calls.isEmpty)
    reader.connected("a")
    await reader.flush()
    XCTAssertEqual(
      Set(calls),
      [
        "userNotes:create", "highlights:create", "readingActivity:checkpoint", "impressions:save",
        "lovedArticles:love", "savedArticles:save", "companionThreads:keep",
      ])
    await reader.flush()
    XCTAssertEqual(calls.count, 7)
    let reopened = Library(directory: folder)
    reopened.activate("a")
    let saved = try XCTUnwrap(reopened.stories.first { $0.id == story.id })
    XCTAssertFalse(try XCTUnwrap(saved.sync).pending(saved))
  }

  func testFinishedOnWebUpdatesAnExistingDownload() async throws {
    try library.add(
      Story(
        title: "Tea", paragraphs: ["A"], remoteID: "a1", accountID: "a",
        sync: ReaderSync(article: "a1")))
    reader.transport = { kind, path, _ in
      XCTAssertEqual(kind, "query")
      switch path {
      case "readerBootstrap:get":
        return Data(
          #"{"article":{"_id":"a1","title":"Tea","content":"A","finishedAt":100},"isBook":false}"#
            .utf8)
      case "impressions:getByArticle", "readingActivity:furthestPlace": return Data("null".utf8)
      case "savedArticles:isSaved", "lovedArticles:isLoved": return Data("false".utf8)
      default: return Data("[]".utf8)
      }
    }
    let story = try await reader.readArticle("a1")
    XCTAssertTrue(story.finished)
    XCTAssertFalse(try XCTUnwrap(story.sync).pending(story))
    XCTAssertNil(reader.syncIssue)
  }

  func testPullKeepsMultipleOwnNotesSeparateFromAnswersAndRestoresPlace() async throws {
    reader.transport = { kind, path, _ in
      XCTAssertEqual(kind, "query")
      let result: String
      switch path {
      case "readerBootstrap:get":
        result = #"{"article":{"_id":"a1","title":"Tea","content":"A\nB\nC"},"isBook":false}"#
      case "userNotes:listByArticle":
        result =
          #"[{"_id":"one","contentPlain":"First","selectedText":"B"},{"_id":"two","contentPlain":"Second","selectedText":"B"}]"#
      case "highlights:listByArticle": result = #"[{"_id":"mark","kind":"underline","text":"C"}]"#
      case "annotations:listByArticle": result = #"[{"anchorText":"A","content":"Question"}]"#
      case "companionThreads:listByArticle":
        result =
          #"[{"_id":"t","selection":"B","turns":[{"role":"assistant","content":"AI"}],"keptAt":1}]"#
      case "readingActivity:furthestPlace": result = #"{"percent":35,"paragraphIndex":1}"#
      case "impressions:getByArticle": result = #"{"rating":3,"note":"Thought"}"#
      default: result = "true"
      }
      return Data(result.utf8)
    }
    let copy = try await reader.readArticle("a1")
    XCTAssertEqual(copy.position, 1)
    XCTAssertEqual(copy.rating, 3)
    XCTAssertEqual(copy.sync?.otherNotes[1], ["First", "Second"])
    XCTAssertEqual(copy.sync?.otherAnswers[1], ["AI"])
    XCTAssertEqual(copy.sync?.otherMarks, [2])
    XCTAssertTrue(copy.notes.isEmpty)
    XCTAssertEqual(copy.pencil?[0], "Question")
    XCTAssertFalse(try XCTUnwrap(copy.sync).pending(copy))
  }

  func testLostReplyDoesNotDuplicateNoteOrRemoveChangedWriting() async throws {
    let story = Story(
      title: "Tea", paragraphs: ["Line"], remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article"), notes: [0: "Hello"])
    try library.add(story)
    var created = 0
    reader.transport = { kind, path, _ in
      if kind == "query" {
        let rows =
          created == 0
          ? "[]"
          : #"[{"_id":"n","selectedText":"Line","contentPlain":"Hello","content":"<p>Hello</p>"}]"#
        return Data(rows.utf8)
      }
      created += 1
      throw ReaderError.service
    }
    await reader.flush()
    XCTAssertNotNil(reader.syncIssue)
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(created, 1)
    library.stories[0].notes = [:]
    reader.transport = { kind, _, _ in
      XCTAssertEqual(kind, "query")
      return Data(
        #"[{"_id":"n","selectedText":"Line","contentPlain":"Edited on web","content":"<p>Edited on web</p>"}]"#
          .utf8)
    }
    await reader.flush()
    XCTAssertEqual(library.stories[0].sync?.otherNotes[0], ["Edited on web"])
  }

  func testLicensedPassageNeverGetsSaved() async throws {
    reader.transport = { _, _, _ in
      Data(
        #"{"article":{"_id":"id","title":"Verse","content":"Line","bible":{"displayVersionId":12}},"isBook":false}"#
          .utf8)
    }
    do {
      _ = try await reader.readArticle("id")
      XCTFail("Expected licensed text to stay online")
    } catch ReaderError.licensed {}
    XCTAssertTrue(library.stories.isEmpty)
  }
}
