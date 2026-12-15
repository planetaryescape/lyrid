import XCTest

@testable import Marginalia

@MainActor final class ReadingSyncTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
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
      case "annotations:listByArticle": result = 
        #"[{"_id":"r","type":"question","anchorText":"A","content":"Question"},{"_id":"h","type":"tension","anchorText":"A","content":"Hidden","wasDismissed":true}]"#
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
    XCTAssertEqual(copy.accountNotes(at: 1).map(\.contentPlain), ["First", "Second"])
    XCTAssertEqual(copy.threads(at: 1).map(\.transcript), ["AI"])
    XCTAssertEqual(copy.threads(at: 1).map(\.kept), [true])
    XCTAssertEqual(copy.sync?.otherMarks, [2])
    XCTAssertTrue(copy.notes.isEmpty)
    XCTAssertNil(copy.pencil)
    XCTAssertEqual(copy.remarks(at: 0).map(\.content), ["Question"])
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
    XCTAssertEqual(
      library.stories[0].accountNotes(at: 0).map(\.contentPlain), ["Edited on web"])
  }

  func testALicensedPassageSavesOnlyItsStudyText() async throws {
    reader.transport = { kind, _, _ in
      kind == "query"
        ? Data(
          #"{"article":{"_id":"id","title":"John 3:16","content":"3:16 Study","bible":{"reference":"John 3:16","displayVersionId":12}},"isBook":false}"#
            .utf8) : Data("null".utf8)
    }
    let story = try await reader.readArticle("id")
    XCTAssertEqual(story.paragraphs, ["3:16 Study"])
    XCTAssertEqual(story.scripture?.displayVersionId, 12)
  }

  func testInterruptedSaveRetainsTheNoteIdentityForFurtherEdits() async throws {
    let story = Story(
      title: "Tea", paragraphs: ["Line"], remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article"), notes: [0: "A"], rating: 3)
    try library.add(story)
    var calls = [String]()
    reader.transport = { _, path, args in
      switch path {
      case "userNotes:listByArticle":
        return Data(
          (calls.isEmpty
            ? "[]"
            : #"[{"_id":"n","selectedText":"Line","contentPlain":"A","content":"<p>A</p>"}]"#).utf8)
      case "userNotes:create":
        calls.append(path)
        return Data(#""n""#.utf8)
      case "userNotes:update":
        XCTAssertEqual(args["noteId"] as? String, "n")
        calls.append(path)
        return Data("null".utf8)
      default: throw ReaderError.service
      }
    }
    await reader.flush()
    XCTAssertNotNil(reader.syncIssue)
    let reopened = Library(directory: folder)
    reopened.activate("a")
    XCTAssertEqual(reopened.stories.first?.sync?.noteIDs[0], "n")
    library.stories[0].notes[0] = "AB"
    await reader.flush()
    XCTAssertEqual(calls, ["userNotes:create", "userNotes:update"])
  }

  func testReflectionAcceptsTheTrimmedServerValue() async throws {
    let story = Story(
      title: "Tea", paragraphs: ["Line"], remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article", reflection: "Hello "), reflection: "Hello world")
    try library.add(story)
    var note: String?
    reader.transport = { kind, _, args in
      if kind == "query" { return Data(#"{"note":"Hello"}"#.utf8) }
      note = args["note"] as? String
      return Data("null".utf8)
    }
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(note, "Hello world")
  }

  func testTimeAndPagesNeedPermissionForThisReaderEvenIfSamplesAreQueued() async throws {
    XCTAssertFalse(reader.measuring("a"))
    let start = Date(timeIntervalSince1970: 1_735_689_600)
    reader.measure(true, for: "a", now: start)
    XCTAssertTrue(reader.measuring("a"))
    XCTAssertFalse(reader.measuring("b"))
    let time = ReadingTime(
      id: UUID(), start: start, end: start.addingTimeInterval(60),
      active: 60000, visible: 60000)
    let story = Story(
      title: "Tea", paragraphs: ["A", "B", "C"], remoteID: "a1", accountID: "a",
      sync: ReaderSync(article: "a1"), readingTimes: [time.id: time], position: 1)
    try library.add(story)
    var visits = [Double]()
    reader.transport = { _, path, args in
      if path == "readingActivity:checkpoint" {
        visits.append(try XCTUnwrap(args["startedAt"] as? Double))
        XCTAssertEqual(args["activeTimeMs"] as? Int, 0)
        XCTAssertEqual(args["visibleTimeMs"] as? Int, 0)
        XCTAssertEqual(args["timeSpentMs"] as? Int, 0)
        XCTAssertNil(args["pageCredit"])
        XCTAssertEqual(args["paragraphIndex"] as? Int, visits.count)
      }
      return Data("null".utf8)
    }
    reader.measure(false, for: "a")
    try await reader.reconcile(story.id, refresh: false)
    XCTAssertTrue(library.stories[0].readingTimes?.isEmpty == true)
    reader.measure(true, for: "a")
    library.stories[0].readingTimes = [time.id: time]
    library.stories[0].position = 2
    try await reader.reconcile(story.id, refresh: false)
    XCTAssertEqual(visits.count, 2)
    XCTAssertEqual(visits.first, visits.last)
  }

  func testConcurrentTypingDoesNotRestoreDeletedRemoteNotesOrFinishRestoredArticle() async throws {
    let start = Date(timeIntervalSince1970: 1_735_689_600)
    reader.measure(true, for: "a", now: start)
    let time = ReadingTime(
      id: UUID(), start: start, end: start.addingTimeInterval(2), timeZone: "America/New_York",
      active: 2000, visible: 2000)
    let story = Story(
      title: "Tea", paragraphs: ["A", "B", "C"], remoteID: "a1", accountID: "a",
      sync: ReaderSync(
        article: "a1", notes: [0: "Old"], noteIDs: [0: "n"], finished: true, position: 2),
      readingTimes: [time.id: time], position: 2, finished: true, notes: [0: "Old"])
    try library.add(story)
    var checkpoint = false
    reader.transport = { [library] _, path, args in
      switch path {
      case "readerBootstrap:get":
        return Data(
          #"{"article":{"_id":"a1","title":"Tea","content":"A\\nB\\nC"},"isBook":false}"#.utf8)
      case "userNotes:listByArticle":
        library?.stories[0].notes[1] = "New"
        return Data("[]".utf8)
      case "readingActivity:checkpoint":
        checkpoint = true
        XCTAssertEqual(args["day"] as? String, "2024-12-31")
        XCTAssertEqual(args["finished"] as? Bool, false)
        XCTAssertEqual(args["activeTimeMs"] as? Int, 2000)
        return Data("null".utf8)
      case "readingActivity:furthestPlace": return Data(#"{"paragraphIndex":2}"#.utf8)
      case "impressions:getByArticle": return Data("null".utf8)
      case "savedArticles:isSaved", "lovedArticles:isLoved": return Data("false".utf8)
      default: return Data("[]".utf8)
      }
    }
    try await reader.reconcile(story.id, refresh: true)
    XCTAssertTrue(checkpoint)
    XCTAssertFalse(library.stories[0].finished)
    XCTAssertEqual(library.stories[0].position, 0)
    XCTAssertEqual(library.stories[0].notes, [1: "New"])
    XCTAssertTrue(library.stories[0].sync?.notes.isEmpty == true)
  }
}
