import SQLite3
import XCTest

@testable import Marginalia

@MainActor final class StoreTests: XCTestCase {
  private var directory = URL.temporaryDirectory

  override func setUp() async throws {
    directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDown() async throws {
    try? FileManager.default.removeItem(at: directory)
  }

  private func library(
    download: @escaping (URL) async throws -> Story = { _ in throw ReaderError.empty }
  ) -> Library {
    Library(directory: directory, download: download)
  }

  private func execute(_ sql: String) throws {
    var database: OpaquePointer?
    defer { sqlite3_close(database) }
    let path = directory.appending(path: "Library.sqlite").path
    XCTAssertEqual(sqlite3_open(path, &database), SQLITE_OK)
    XCTAssertEqual(
      sqlite3_exec(database, sql, nil, nil, nil), SQLITE_OK,
      String(cString: sqlite3_errmsg(database)))
  }

  private func address() throws -> URL {
    try XCTUnwrap(URL(string: "https://example.com/" + UUID().uuidString))
  }

  func testAccountDownloadsStayHiddenUntilActivationAndNeverSuppressDeviceCopies() throws {
    let store = library()
    let url = try address()
    let local = Story(title: "Shared", url: url, paragraphs: ["A"])
    let remote = Story(title: "Account", url: url, paragraphs: ["B"], remoteID: "b", accountID: "me")
    XCTAssertThrowsError(try store.insert([local, remote]))
    XCTAssertTrue(store.stories.isEmpty)
    store.activate("me")
    try store.insert([remote, local])
    let cold = library()
    XCTAssertEqual(cold.stories.map(\.title), ["Shared"])
    cold.activate("me")
    XCTAssertEqual(cold.stories.count, 2)
    cold.activate(nil)
    XCTAssertEqual(cold.stories.map(\.title), ["Shared"])
  }

  func testMigratesExistingLibraryWithEveryFieldAndOrder() throws {
    var first = Story(title: "First", paragraphs: ["One", "Two"])
    first.position = 1
    first.audioPosition = 1
    first.marks = [0, 1]
    first.notes = [1: "Keep"]
    first.summary = "Short"
    first.favorite = true
    let second = Story(title: "Second", paragraphs: ["Three"], finished: true)
    let legacy = directory.appending(path: "Library.json")
    let encoded = try JSONEncoder().encode([first, second])
    XCTAssertFalse(String(decoding: encoded, as: UTF8.self).contains("keptAnswers"))
    try encoded.write(to: legacy)

    XCTAssertEqual(library().stories, [first, second])
    XCTAssertEqual(try Data(contentsOf: legacy), encoded)
    XCTAssertEqual(library().stories, [first, second])
  }

  func testUnreadableLegacyLibraryBlocksWritesAndRecovers() async throws {
    let legacy = directory.appending(path: "Library.json")
    let damaged = Data("not json".utf8)
    try damaged.write(to: legacy)
    let library = library()
    let failure = try XCTUnwrap(library.loadFailure)
    XCTAssertThrowsError(try library.add(Story(title: "New", paragraphs: ["Text"]))) {
      XCTAssertEqual($0.localizedDescription, failure)
    }
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertEqual(try Data(contentsOf: legacy), damaged)

    let story = Story(title: "Old", paragraphs: ["Text"])
    try JSONEncoder().encode([story]).write(to: legacy)
    await library.receive()
    XCTAssertNil(library.loadFailure)
    XCTAssertEqual(library.stories, [story])
  }

  func testUnreadableDatabaseStaysUntouched() throws {
    let file = directory.appending(path: "Library.sqlite")
    let damaged = Data(repeating: 7, count: 4096)
    try damaged.write(to: file)
    let library = library()
    XCTAssertNotNil(library.loadFailure)
    XCTAssertThrowsError(try library.persist())
    XCTAssertEqual(try Data(contentsOf: file), damaged)
  }

  func testNewFieldsSurviveReopening() throws {
    var story = Story(title: "Essay", paragraphs: ["Text"])
    story.saved = true
    story.keptAnswers = [0: "Answer"]
    story.reflection = "Thought"
    story.rating = 4
    story.pencil = [0: "Drawing"]
    try library().add(story)
    XCTAssertEqual(library().stories, [story])
  }

  func testAudioProgressWritesOnlyItsStory() throws {
    let library = library()
    let untouched = Story(title: "Untouched", paragraphs: ["One"])
    try library.add(untouched)
    try library.add(Story(title: "Playing", paragraphs: ["One", "Two"]))
    try execute(
      """
      CREATE TRIGGER guard BEFORE UPDATE ON stories WHEN old.id = '\(untouched.id.uuidString)'
      BEGIN SELECT RAISE(ABORT, 'rewrote an unchanged story'); END
      """)
    library.stories[0].audioPosition = 1
    try library.persist()
    XCTAssertEqual(self.library().stories, library.stories)
  }

  func testDeletingOneReaderRemovesHiddenCopiesAndTwinsWithoutTouchingOtherReaders() async throws {
    let file = directory.appending(path: "Library.json")
    let local = Story(title: "Local", paragraphs: ["Mine"])
    let reader = UUID().uuidString
    var one = Story(title: "One", paragraphs: ["A"], remoteID: "item", accountID: reader)
    one.notes[0] = "A private note"
    var twin = one
    twin.id = UUID()
    let other = Story(title: "Two", paragraphs: ["B"], remoteID: "item", accountID: "other")
    try JSONEncoder().encode([one, other, local, twin]).write(to: file)
    let store = library()
    store.activate("other")
    XCTAssertEqual(store.twins.map(\.id), [twin.id])
    let work = try store.removeDownloads(for: reader)
    XCTAssertEqual(Set(work.removed.map(\.id)), Set([one.id, twin.id]))
    XCTAssertEqual(store.activeAccount, "other")
    XCTAssertTrue(store.twins.isEmpty)
    XCTAssertEqual(
      try JSONDecoder().decode([Story].self, from: Data(contentsOf: file)), [other, local])
    try await store.persistAside()
    let next = library()
    next.activate(reader)
    XCTAssertEqual(next.stories, [local])
    next.activate("other")
    XCTAssertEqual(Set(next.stories.map(\.id)), Set([local.id, other.id]))
  }

  func testDeletionWaitsForAWorkingStoreAndChecksTheBrowserAccount() async throws {
    let code = UUID().uuidString
    let preferences = try XCTUnwrap(UserDefaults(suiteName: code))
    defer { preferences.removePersistentDomain(forName: code) }
    let store = library()
    let reader = AccountReader(preferences: preferences)
    reader.transport = { _, _, _ in Data("null".utf8) }
    reader.library = store
    reader.connected(code)
    reader.scheduled?.cancel()
    try store.insert([Story(title: "Here", paragraphs: ["Mine"], accountID: code)])
    reader.deleted("other")
    XCTAssertEqual(reader.owner, code)
    XCTAssertNil(preferences.stringArray(forKey: "deletedDownloads"))
    try execute(
      "CREATE TRIGGER hold BEFORE DELETE ON stories BEGIN SELECT RAISE(ABORT,'busy'); END")
    preferences.set([code], forKey: "deletedDownloads")
    reader.connected(nil, leaving: true)
    await reader.removeDeletedDownloads()
    XCTAssertEqual(preferences.stringArray(forKey: "deletedDownloads"), [code])
    try execute("DROP TRIGGER hold")
    await reader.removeDeletedDownloads()
    XCTAssertNil(preferences.stringArray(forKey: "deletedDownloads"))
    let next = library()
    next.activate(code)
    XCTAssertTrue(next.stories.isEmpty)
  }

  func testDeletedStoryStaysDeletedAfterLaterSaves() throws {
    let library = library()
    for title in ["A", "B", "C"] {
      try library.add(Story(title: title, paragraphs: ["One", "Two"]))
    }
    library.stories.remove(at: 1)
    try library.persist()
    library.stories[0].audioPosition = 1
    try library.persist()
    XCTAssertEqual(library.stories.map(\.title), ["C", "A"])
    XCTAssertEqual(self.library().stories, library.stories)
  }

  func testFailedWriteRollsBackAndCanBeRetried() throws {
    let library = library()
    let first = Story(title: "First", paragraphs: ["One", "Two"])
    try library.add(first)
    try execute(
      """
      CREATE TRIGGER guard BEFORE INSERT ON stories WHEN new.id != '\(first.id.uuidString)'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END
      """)
    library.stories[0].position = 1
    let second = Story(title: "Second", paragraphs: ["One"])
    XCTAssertThrowsError(try library.add(second))
    XCTAssertEqual(library.stories.map(\.title), ["First"])
    XCTAssertEqual(library.stories[0].position, 1)
    XCTAssertEqual(self.library().stories, [first])

    try execute("DROP TRIGGER guard")
    try library.add(second)
    XCTAssertEqual(self.library().stories, library.stories)
    XCTAssertEqual(library.stories.map(\.title), ["Second", "First"])
  }

  func testDownloadFailureStaysInlineAndRetries() async throws {
    let url = try address()
    var offline = true
    let library = library { url in
      if offline { throw ReaderError.empty }
      return Story(title: "Arrived", url: url, paragraphs: ["Text"])
    }
    await library.fetch(url)
    XCTAssertEqual(library.failures[url], ReaderError.empty.localizedDescription)
    XCTAssertEqual(library.pending, [url])
    XCTAssertNil(library.message)
    offline = false
    await library.fetch(url)
    XCTAssertNil(library.failures[url])
    XCTAssertTrue(library.pending.isEmpty)
    XCTAssertEqual(library.stories.map(\.title), ["Arrived"])
  }

  func testLinkCannotBeRemovedDuringDownload() async throws {
    let url = try address()
    let started = expectation(description: "started")
    var resume: CheckedContinuation<Void, Never>?
    let library = library { url in
      await withCheckedContinuation {
        resume = $0
        started.fulfill()
      }
      return Story(title: "Arrived", url: url, paragraphs: ["Text"])
    }
    library.pending = [url]
    let task = Task { await library.fetch(url) }
    await fulfillment(of: [started])
    XCTAssertThrowsError(try library.dismiss(url))
    XCTAssertEqual(library.pending, [url])
    resume?.resume()
    await task.value
    XCTAssertTrue(library.pending.isEmpty)
    XCTAssertEqual(library.stories.count, 1)
  }

  func testInsecureLinksDownloadOnceOverHTTPS() async throws {
    let path = UUID().uuidString
    let plain = try XCTUnwrap(URL(string: "http://example.com:80/\(path)?q=a%20b#part"))
    let secure = try XCTUnwrap(URL(string: "https://example.com/\(path)?q=a%20b#part"))
    var requests: [URL] = []
    let library = library { url in
      requests.append(url)
      return Story(title: "Essay", url: url, paragraphs: ["Text"])
    }
    await library.fetch(plain)
    await library.fetch(secure)
    XCTAssertEqual(requests, [secure])
    XCTAssertEqual(library.stories.map(\.url), [secure])
  }

  func testExtractionKeepsNestedBlocksInOrderWithoutRepeats() throws {
    let url = try address()
    let story = try Story.extract(
      """
      <article><h1>Title</h1><div>Loose <em>text</em><p>Inside</p>after</div>
      <blockquote><p>Quote one</p><p>Quote two</p></blockquote>
      <ul><li>Parent<ul><li>Child</li></ul></li></ul><h4>Deep heading</h4>
      <p>Line one<br>line two</p><p>An <ins>inserted</ins> word</p>
      <pre><code>if x {
        y

      }</code></pre><figure><figcaption>Caption</figcaption></figure></article>
      """, url: url)
    XCTAssertEqual(
      story.paragraphs,
      [
        "Loose text", "Inside", "after", "Quote one", "Quote two", "Parent", "Child",
        "Deep heading", "Line one\nline two", "An inserted word", "if x {\n  y\n\n}", "Caption",
      ])
  }

  func testRemoteImportPrefersHTMLWhenItHoldsTheText() {
    XCTAssertEqual(
      Story.paragraphs(
        html: "<h1>Title</h1><p>First.</p><blockquote>Second.</blockquote>",
        text: "Title First. Second.", title: "Title").lines,
      ["First.", "Second."])
  }

  func testRemoteImportFallsBackToPlainTextWhenHTMLLosesText() {
    let text = "First paragraph.\nSecond paragraph."
    let expected = ["First paragraph.", "Second paragraph."]
    for html in [nil, "", "<img src='page.png'>", "<p>First paragraph.</p>"] {
      XCTAssertEqual(Story.paragraphs(html: html, text: text, title: "Title").lines, expected)
    }
  }

  func testMinutesRoundUpAndRemainingFollowsPosition() {
    let words = { (count: Int) in Array(repeating: "word", count: count).joined(separator: " ") }
    var story = Story(title: "Essay", paragraphs: [words(210), words(211)])
    XCTAssertEqual(story.minutes, 3)
    XCTAssertEqual(story.remainingMinutes, 3)
    story.position = 1
    XCTAssertEqual(story.remainingMinutes, 2)
    story.finished = true
    XCTAssertEqual(story.remainingMinutes, 0)
    XCTAssertEqual(Story(title: "Short", paragraphs: [words(210)]).minutes, 1)
  }

  func testWordsAreSplitByEveryKindOfSpace() {
    let expected = [
      "": 0, "  \n\t ": 0, "one": 1, " one  two\r\nthree ": 3, "a\u{A0}b\u{2003}c\u{3000}d": 4,
      "caf\u{E9} \u{1F600} \u{65E5}\u{672C}": 3, "well-known isn\u{2019}t": 2,
    ]
    for (text, count) in expected { XCTAssertEqual(Story.words(text), count, text) }
  }
}
