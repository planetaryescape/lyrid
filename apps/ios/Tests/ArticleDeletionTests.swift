import SQLite3
import XCTest

@testable import Marginalia

@MainActor final class ArticleDeletionTests: XCTestCase {
  private var folder: URL!
  private var account: AccountReader!
  private var library: Library!
  private var calls = [String]()
  private var held = Set<String>()
  private var refusal: Error?
  private var during: (() -> Void)?
  private var highlights = 0
  private var historyRefusal: Error?

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    account = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    account.library = library
    account.connected("reader")
    account.scheduled?.cancel()
    account.transport = { [weak self] _, path, args in
      guard let self else { throw ReaderError.service }
      return try answer(path, args["articleId"] as? String ?? "")
    }
  }

  override func tearDown() async throws {
    account.scheduled?.cancel()
    account.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
  }

  private func answer(_ path: String, _ id: String) throws -> Data {
    calls.append(path)
    switch path {
    case "articles:remove":
      during?()
      if let refusal { throw refusal }
      held.remove(id)
      return Data("null".utf8)
    case "articles:deletionPreview":
      guard held.contains(id) else { return Data("null".utf8) }
      return Data(
        #"{"highlights":\#(highlights),"userNotes":0,"companionThreads":0,"impressions":0,"reflections":0,"partial":false,"fromFeed":false,"inReader":false}"#
          .utf8)
    case "readingActivity:checkpoint", "lookups:record":
      if let historyRefusal { throw historyRefusal }
      return Data("null".utf8)
    case "readerBootstrap:get":
      return Data(
        (held.contains(id)
          ? #"{"article":{"_id":"\#(id)","title":"Kept","content":"One"},"isBook":false}"# : "null")
          .utf8)
    default: return Data("null".utf8)
    }
  }

  private func copy(
    _ article: String, unit: Int? = nil, owner: String = "reader", automatic: Bool = false
  ) -> Story {
    held.insert(article)
    var story = Story(
      title: article, paragraphs: ["One", "Two"],
      remoteID: article + (unit.map { "?unit=\($0)" } ?? ""), accountID: owner)
    story.sync = ReaderSync(article: article, unit: unit, unitKey: unit.map(String.init))
    if automatic { story.stamp = OfflineStamp(automatic: true) }
    return story
  }

  private var stored: [String] {
    let again = Library(directory: folder)
    again.activate("reader")
    return again.stories.map(\.title)
  }

  func testACopySavedByHandLeavesWithItsUnsentChanges() async throws {
    var mine = copy("a1")
    mine.notes[1] = "Not sent"
    mine.drafts = ["1": KeptDraft(words: "Half")]
    try library.insert([mine, copy("a2"), Story(title: "Pasted", paragraphs: ["Text"])])
    XCTAssertFalse(library.canRelease(mine))

    try await account.delete("a1")

    XCTAssertEqual(Set(library.stories.map(\.title)), ["a2", "Pasted"])
    XCTAssertEqual(Set(stored), ["a2", "Pasted"])
    calls = []
    await account.flush()
    XCTAssertEqual(calls, [])
  }

  func testAnAutomaticCopyLeavesToo() async throws {
    try library.insert([copy("a1", automatic: true)])
    try await account.delete("a1")
    XCTAssertEqual(stored, [])
  }

  func testEveryPartOfABookLeaves() async throws {
    try library.insert([copy("b", unit: 0), copy("b", unit: 1), copy("b2", unit: 0)])
    try await account.delete("b")
    XCTAssertEqual(library.stories.map(\.remoteID), ["b2?unit=0"])
    XCTAssertEqual(stored, ["b2"])
  }

  func testASecondCopyOfTheSameArticleLeaves() async throws {
    try library.insert([copy("a1")])
    var twin = copy("a1")
    twin.notes[0] = "Other"
    library.twins = [twin]
    try await account.delete("a1")
    XCTAssertEqual(library.stories, [])
    XCTAssertEqual(library.twins, [])
    XCTAssertEqual(stored, [])
  }

  func testAnotherAccountsCopyStays() async throws {
    library.activate("someone")
    try library.insert([copy("a1", owner: "someone")])
    library.activate("reader")
    try library.insert([copy("a1")])
    try await account.delete("a1")
    XCTAssertEqual(library.stories, [])
    library.activate("someone")
    XCTAssertEqual(library.stories.map(\.accountID), ["someone"])
  }

  func testAFailedDeletionKeepsTheCopy() async throws {
    try library.insert([copy("a1")])
    for error in [ReaderError.unreachable, .service] {
      refusal = error
      do {
        try await account.delete("a1")
        XCTFail("The deletion did not fail")
      } catch { XCTAssertEqual(error as? ReaderError, refusal as? ReaderError) }
    }
    XCTAssertEqual(stored, ["a1"])
    XCTAssertEqual(account.deletedArticles, [])
    XCTAssertEqual(account.inFlight, [])
  }

  func testAnArticleAlreadyDeletedElsewhereLosesItsCopy() async throws {
    try library.insert([copy("a1")])
    held = []
    refusal = ReaderError.service
    try await account.delete("a1")
    XCTAssertEqual(stored, [])
  }

  func testASyncingArticleWaitsAndNothingIsSentWhileItIsDeleted() async throws {
    let story = copy("a1")
    try library.insert([story])
    account.inFlight = [story.id]
    do {
      try await account.delete("a1")
      XCTFail("The deletion did not wait")
    } catch { XCTAssertTrue(error is ShelfAction.Busy) }
    XCTAssertEqual(calls, [])
    account.inFlight = []
    during = { [weak self] in XCTAssertEqual(self?.account.inFlight, [story.id]) }
    try await account.delete("a1")
    XCTAssertEqual(library.stories, [])
  }

  private func lookup(_ story: Story, localOnly: Bool) throws -> DefinitionRecord {
    try DefinitionRecord(
      context: XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "One")),
      answer: "A number.", localOnly: localOnly)
  }

  func testReadingTimeAndWordsAreSentBeforeTheQuestion() async throws {
    var mine = copy("a1")
    let start = Date.now
    account.measure(true, for: "reader", now: start)
    let time = ReadingTime(id: UUID(), start: start, end: start.addingTimeInterval(60))
    mine.readingTimes = [time.id: time]
    mine.dictionaryLookups = [try lookup(mine, localOnly: false)]
    try library.insert([mine])
    historyRefusal = ReaderError.service

    let refused = try await account.checkDeletion(of: "a1")
    XCTAssertTrue(refused.history)
    XCTAssertTrue(refused.facts("article").contains("could not be sent"))
    XCTAssertFalse(refused.facts("article").contains("Your reading time"))

    historyRefusal = nil
    let sent = try await account.checkDeletion(of: "a1")
    XCTAssertFalse(sent.history)
    XCTAssertTrue(
      sent.facts("article").contains("Your reading time and the words you looked up stay."))
    XCTAssertEqual(
      Set(calls.filter { $0 != "articles:deletionPreview" }),
      [
        "readingActivity:checkpoint", "lookups:record",
      ])
  }

  func testWordsOnlyOnThisDeviceAreCounted() async throws {
    var mine = copy("a1")
    mine.dictionaryLookups = [try lookup(mine, localOnly: true)]
    try library.insert([mine])
    let check = try await account.checkDeletion(of: "a1")
    XCTAssertEqual(check.words, 1)
    XCTAssertFalse(check.history)
    XCTAssertTrue(
      check.facts("article").contains("1 word you looked up is only in this device’s dictionary."))
  }

  func testAChangeAfterTheQuestionIsNoticed() async throws {
    try library.insert([copy("a1")])
    let first = try await account.checkDeletion(of: "a1")
    let same = try await account.checkDeletion(of: "a1")
    XCTAssertEqual(first, same)
    highlights = 1
    let later = try await account.checkDeletion(of: "a1")
    XCTAssertNotEqual(first, later)
  }

  func testTheQuestionWaitsForASyncInProgress() async throws {
    let story = copy("a1")
    try library.insert([story])
    account.inFlight = [story.id]
    let check = Task { try await account.checkDeletion(of: "a1") }
    try await Task.sleep(for: .milliseconds(250))
    XCTAssertEqual(calls, [])
    account.inFlight = []
    _ = try await check.value
    XCTAssertEqual(calls, ["articles:deletionPreview"])
  }

  func testAnotherAccountCannotConfirmTheDeletion() async throws {
    try library.insert([copy("a1")])
    held = []
    refusal = ReaderError.service
    during = { [weak self] in self?.account.owner = "someone" }
    do {
      try await account.delete("a1")
      XCTFail("The deletion did not fail")
    } catch {}
    XCTAssertEqual(stored, ["a1"])
    XCTAssertFalse(calls.contains("readerBootstrap:get"))
  }

  func testTheMigratedFileLosesOnlyThisCopy() async throws {
    let file = folder.appending(path: "Library.json")
    try JSONEncoder().encode([copy("a1"), copy("a1", owner: "someone"), copy("a2")])
      .write(to: file)
    try library.insert([copy("a1")])
    try await account.delete("a1")
    let kept = try JSONDecoder().decode([Story].self, from: Data(contentsOf: file))
    XCTAssertEqual(kept.map(\.title), ["a1", "a2"])
    XCTAssertEqual(kept.first?.accountID, "someone")
  }

  private func sql(_ statement: String) throws {
    var database: OpaquePointer?
    defer { sqlite3_close(database) }
    XCTAssertEqual(
      sqlite3_open(folder.appending(path: "Library.sqlite").path, &database), SQLITE_OK)
    XCTAssertEqual(sqlite3_exec(database, statement, nil, nil, nil), SQLITE_OK)
  }

  func testAFailedCleanupCanRunAgain() async throws {
    let story = copy("a1")
    try library.insert([story])
    try sql("CREATE TRIGGER hold BEFORE DELETE ON stories BEGIN SELECT RAISE(ABORT,'busy'); END")
    try await account.delete("a1")
    XCTAssertEqual(library.stories, [story])
    XCTAssertNotNil(library.message)
    try sql("DROP TRIGGER hold")
    try await account.delete("a1")
    XCTAssertEqual(library.stories, [])
    XCTAssertEqual(stored, [])
  }

  func testUnsentChangesAreCounted() {
    var story = copy("a1")
    XCTAssertEqual(story.unsentChanges, 0)
    story.position = 1
    XCTAssertEqual(story.unsentChanges, 0)
    story.notes[0] = "Note"
    story.marks = [1]
    story.rating = 4
    story.saved = true
    story.drafts = ["1": KeptDraft(words: "Half")]
    XCTAssertEqual(story.unsentChanges, 5)
  }

  func testOnlyArticlesInTheAccountCanBeDeleted() {
    var passage = copy("psalm")
    XCTAssertTrue(passage.canBeDeleted)
    XCTAssertFalse(Story(title: "Pasted", paragraphs: ["Text"]).canBeDeleted)
    passage.scripture = try? JSONDecoder().decode(
      Scripture.self, from: Data(#"{"reference":"Psalm 1"}"#.utf8))
    XCTAssertNotNil(passage.scripture)
    XCTAssertFalse(passage.canBeDeleted)
  }

  func testTheQuestionSaysWhatGoesAndWhatStays() throws {
    func preview(_ fields: String) throws -> DeletionPreview {
      try JSONDecoder().decode(DeletionPreview.self, from: Data("{\(fields)}".utf8))
    }
    let empty = try preview(
      #""highlights":0,"userNotes":0,"companionThreads":0,"impressions":0,"reflections":0,"partial":false,"fromFeed":false,"inReader":false"#
    )
    XCTAssertEqual(empty.marks(unsent: 0), "You have no highlights or notes in it.")
    XCTAssertNil(empty.marks(unsent: 1))
    XCTAssertNil(empty.sources)
    XCTAssertNil(empty.links)
    let full = try preview(
      #""highlights":1,"userNotes":2,"companionThreads":0,"impressions":1,"reflections":1,"partial":false,"fromFeed":true,"inReader":true,"shared":true"#
    )
    XCTAssertEqual(
      full.marks(unsent: 0),
      "This also deletes 1 highlight, 2 notes, 1 reflection and your rating and comments.")
    XCTAssertEqual(
      full.sources,
      "The copy in Readwise Reader stays, with its highlights. Lyrid won’t add it again from your feeds and Readwise Reader. You can still add its link yourself."
    )
    let check = DeletionCheck(preview: full, unsent: 0, words: 0, history: false)
    XCTAssertTrue(
      check.facts("article").contains(
        "\n\nIts share links stop working. Adding it again doesn’t bring them back.\n\n"))
    let many = try preview(
      #""highlights":500,"userNotes":0,"companionThreads":0,"impressions":0,"reflections":0,"partial":true,"fromFeed":true,"inReader":false"#
    )
    XCTAssertEqual(
      many.marks(unsent: 0),
      "This also deletes all your highlights, notes, saved answers, rating and reflections in it.")
    XCTAssertEqual(
      many.sources,
      "Lyrid won’t add it again from your feeds. You can still add its link yourself.")
  }
}
