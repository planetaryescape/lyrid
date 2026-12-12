import XCTest

@testable import Marginalia

@MainActor final class DefinitionTests: XCTestCase {
  private let line = "He caught a bass. She played the bass. Nobody cared."

  func testOverlappingSelectionCountsEarlierStarts() throws {
    let story = Story(title: "Repetition", paragraphs: ["very very very"])
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "very very", offset: 5))
    XCTAssertEqual(context.occurrence, 1)
    XCTAssertEqual(context.contextOccurrence, 1)
  }

  func testDefinitionUsesSelectedOccurrenceAndWebParagraph() throws {
    var story = Story(title: "Bass", paragraphs: [line])
    story.pageSource = PageSource(
      sourceId: "p", paragraphWords: [1, 10], nativeIndices: [-1, 0], coverage: "0",
      timeZone: "UTC", goalWords: nil, pendingGoalDay: nil, pendingGoalWords: nil)
    let index = (line as NSString).range(of: "bass.", options: .backwards).location
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "bass.", offset: index))
    XCTAssertEqual(context.word, "bass")
    XCTAssertEqual(context.occurrence, 1)
    XCTAssertEqual(context.sentence, "She played the bass.")
    XCTAssertEqual(context.paragraph, 1)
    XCTAssertNil(DefinitionContext(story: story, paragraph: 0, selection: "bass.", offset: 0))
    XCTAssertNil(DefinitionContext(story: story, paragraph: 0, selection: "bass.", offset: Int.max))
    XCTAssertNil(DefinitionContext(story: story, paragraph: 0, selection: "."))
  }

  func testOnlySelectedParagraphEntersDefineRequest() throws {
    let story = Story(
      title: "Title", paragraphs: ["Private", line, "Elsewhere"], notes: [1: "My margin"])
    let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 1, selection: "bass"))
    let fields = try context.request(title: story.title, sync: ReaderSync(article: "a"))
    XCTAssertEqual(fields["paragraphs"] as? [String], [line])
    XCTAssertEqual(fields["paragraphIndices"] as? [Int], [1])
    XCTAssertEqual(fields["mode"] as? String, "define")
    XCTAssertEqual(fields["sentence"] as? String, "He caught a bass.")
    XCTAssertEqual(fields["web"] as? Bool, false)
    XCTAssertTrue(JSONSerialization.isValidJSONObject(fields))
  }

  func testOversizedParagraphStaysBoundedAroundUnicodeSelection() throws {
    let line = "café. " + String(repeating: "𐐀 ", count: 9000) + "Le café."
    let story = Story(title: "Books", paragraphs: [line])
    let index = (line as NSString).range(of: "café", options: .backwards).location
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "café", offset: index))
    XCTAssertLessThanOrEqual(context.excerpt.utf16.count, 20000)
    XCTAssertLessThanOrEqual(context.sentence.utf16.count, 2000)
    XCTAssertTrue(context.sentence.contains("café"))
    XCTAssertFalse(context.excerpt.contains("�"))
    XCTAssertEqual(context.occurrence, 1)
    XCTAssertEqual(context.contextOccurrence, 0)
  }

  func testLookupStoresOneSenseWithoutMarkdown() {
    XCTAssertEqual(
      DefinitionContext.sense("**tarn** means a [lake](https://example.org). More.\n\nExtra."),
      "tarn means a lake.")
    XCTAssertEqual(DefinitionContext.sense("A small lake"), "A small lake")
  }

  func testOfflineLookupPersistsAndOnlySyncsToItsAccount() async throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let suite = directory.lastPathComponent
    let prefs = try XCTUnwrap(UserDefaults(suiteName: suite))
    let reader = AccountReader(preferences: prefs)
    var library = Library(directory: directory)
    defer {
      prefs.removePersistentDomain(forName: suite)
      try? FileManager.default.removeItem(at: directory)
    }
    library.activate("a")
    let story = Story(
      title: "Story", paragraphs: [line], remoteID: "a1?unit=3", accountID: "a",
      sync: ReaderSync(article: "a1", unit: 3, unitKey: "chapter"))
    try library.add(story)
    let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "bass"))
    let record = try DefinitionRecord(context: context, answer: "A fish.")
    try library.recordDefinition(record, for: story)
    let retry = try DefinitionRecord(context: context, answer: "A freshwater fish.")
    try library.recordDefinition(retry, for: story)
    library = Library(directory: directory)
    reader.library = library
    library.activate("a")
    XCTAssertEqual(library.stories.first?.dictionaryLookups, [retry])
    XCTAssertTrue(DeviceDictionary.entries(library.stories, matching: "").isEmpty)
    reader.owner = "b"
    reader.transport = { _, _, _ in
      XCTFail("Wrong account")
      throw ReaderError.login
    }
    do {
      try await reader.flushDefinitions(story.id)
      XCTFail("Expected sign-in failure")
    } catch ReaderError.login {}
    reader.owner = "a"
    reader.transport = { _, _, _ in throw ReaderError.service }
    do {
      try await reader.flushDefinitions(story.id)
      XCTFail("Expected transport failure")
    } catch ReaderError.service {}
    XCTAssertEqual(library.stories.first?.dictionaryLookups, [retry])
    var calls = 0
    reader.transport = { kind, path, args in
      calls += 1
      XCTAssertEqual(kind, "mutation")
      XCTAssertEqual(path, "lookups:record")
      XCTAssertEqual(args["articleId"] as? String, "a1")
      XCTAssertEqual(args["unitIndex"] as? Int, 3)
      XCTAssertEqual(args["sense"] as? String, "A freshwater fish.")
      XCTAssertEqual(args["sentence"] as? String, "He caught a bass.")
      return Data(#""lookup""#.utf8)
    }
    try await reader.flushDefinitions(story.id)
    try await reader.flushDefinitions(story.id)
    XCTAssertEqual(calls, 1)
    XCTAssertNil(library.stories.first?.dictionaryLookups)
  }

  func testNewerSenseSurvivesAnEarlierReply() async throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let library = Library(directory: directory)
    let reader = AccountReader()
    defer { try? FileManager.default.removeItem(at: directory) }
    reader.owner = "a"
    reader.library = library
    library.activate("a")
    let story = Story(
      title: "Story", paragraphs: [line], remoteID: "a1", accountID: "a",
      sync: ReaderSync(article: "a1"))
    try library.add(story)
    let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "bass"))
    try library.recordDefinition(DefinitionRecord(context: context, answer: "A fish."), for: story)
    let next = try DefinitionRecord(context: context, answer: "A freshwater fish.")
    reader.transport = { _, _, _ in
      try library.recordDefinition(next, for: story)
      return Data(#""lookup""#.utf8)
    }
    try await reader.flushDefinitions(story.id)
    XCTAssertEqual(library.stories.first?.dictionaryLookups, [next])
  }

  func testLocalDictionarySearchMatchesSenseAndKeepsTwoUsages() throws {
    var story = Story(title: "A day", paragraphs: [line])
    let first = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "bass"))
    let index = (line as NSString).range(of: "bass", options: .backwards).location
    let next = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "bass", offset: index))
    story.dictionaryLookups = [
      try DefinitionRecord(context: first, answer: "A fish."),
      try DefinitionRecord(context: next, answer: "A musical instrument."),
    ]
    XCTAssertEqual(DeviceDictionary.entries([story], matching: " BASS ").count, 2)
    XCTAssertEqual(
      DeviceDictionary.entries([story], matching: "musical").first?.lookup.occurrence, 1)
  }
}
