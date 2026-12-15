import XCTest

@testable import Marginalia

@MainActor final class DefinitionTests: XCTestCase {
  private let line = "He caught a bass. She played the bass. Nobody cared."

  func testDictionaryWorksWithoutAModelAndRecognizesInflections() async throws {
    let story = Story(title: "Reading", paragraphs: [line])
    let noun = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "bass"))
    let senses = try await EnglishDictionary.shared.meanings(in: noun)
    XCTAssertTrue(senses.contains { $0.part == "noun" && $0.definition.contains("fish") })
    XCTAssertTrue(senses.contains { $0.definition.contains("voice") })
    XCTAssertEqual(senses.count, Set(senses.map(\.id)).count)
    let preview = WordMeaning.preview(senses)
    XCTAssertEqual(preview.map(\.pronunciation), ["bæs"])
    XCTAssertTrue(preview.first?.definition.contains("spiny-finned fishes") == true)
    XCTAssertFalse(preview.contains { $0.definition.contains("flesh") })
    let verb = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "caught"))
    let definitions = try await EnglishDictionary.shared.meanings(in: verb)
    XCTAssertTrue(definitions.contains { $0.word == "catch" && $0.part == "verb" })
    let phrase = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "played the bass"))
    let missing = try await EnglishDictionary.shared.meanings(in: phrase)
    XCTAssertTrue(missing.isEmpty)
  }

  func testNearbyWordsSortOfflineMeaningsAtTheSelectedOccurrence() async throws {
    let sentence = "I caught a bass while you played the bass."
    for (term, line, clue) in [
      ("bass", sentence, "fish"),
      ("bass", "She played the bass.", "musical instruments"),
      ("bank", "The bank lent me money.", "financial"),
      ("bank", "We sat on the bank beside the water.", "water"),
      ("spring", "Water rose from the spring.", "water"),
      ("down", "The pillow was filled with down.", "feathers"),
      ("bark", "The tree lost its bark.", "covering"),
      ("light", "Turn off the light.", "illumination"),
    ] {
      let story = Story(title: "Reading", paragraphs: [line])
      let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: term))
      let senses = try await EnglishDictionary.shared.meanings(in: context)
      XCTAssertTrue(senses.first?.definition.contains(clue) == true, line)
    }
    let selection = (sentence as NSString).range(of: "bass", options: .backwards)
    let music = try XCTUnwrap(
      DefinitionContext(
        story: Story(title: "Music", paragraphs: [sentence]), paragraph: 0,
        selection: "bass", offset: selection.location))
    let entries = try await EnglishDictionary.shared.meanings(in: music)
    XCTAssertTrue(entries.first?.definition.contains("musical instruments") == true)
    XCTAssertEqual(WordMeaning.preview(entries).map(\.pronunciation), ["beɪs"])
    let ambiguous = try XCTUnwrap(
      DefinitionContext(
        story: Story(title: "Words", paragraphs: ["The bass."]), paragraph: 0,
        selection: "bass"))
    let choices = try await EnglishDictionary.shared.meanings(in: ambiguous)
    XCTAssertEqual(Set(WordMeaning.preview(choices).map(\.pronunciation)), ["beɪs", "bæs"])
  }

  func testOnlyAClearDictionaryMatchCanGuideTheModel() async throws {
    let story = Story(
      title: "Ferry",
      paragraphs: [
        "A cormorant stood by the ramp.", "The bass.", "We sat on the bank beside the water.",
      ])
    for (index, word, clue) in [
      (0, "cormorant", "seabird"), (1, "bass", ""), (2, "bank", "sloping"),
    ] {
      let context = try XCTUnwrap(
        DefinitionContext(story: story, paragraph: index, selection: word))
      let meanings = try await EnglishDictionary.shared.meanings(in: context)
      let prompt = Companion.definitionPrompt(context, meanings: meanings)
      XCTAssertTrue(prompt.contains(context.markedSentence))
      XCTAssertFalse(prompt.contains("financial institution"))
      if clue.isEmpty {
        XCTAssertEqual(prompt, Companion.definitionPrompt(context))
      } else {
        XCTAssertTrue(prompt.contains(clue))
        XCTAssertFalse(Companion.definitionPrompt(context).contains(clue))
      }
    }
  }

  func testLongSentencesRevealTheSelectedWordAndCanExpand() throws {
    let sentence =
      String(repeating: "the old café by the 𐐀 river and ", count: 40)
      + "the new café across the street " + String(repeating: "by the busy corner ", count: 18)
    let story = Story(title: "Streets", paragraphs: [sentence])
    let match = (sentence as NSString).range(of: "café", options: .backwards)
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "café", offset: match.location))
    let short = context.passage(expanded: false)
    XCTAssertTrue(short.text.contains("new café across"))
    XCTAssertLessThanOrEqual(short.text.utf16.count, 210)
    XCTAssertEqual(short.selection, (short.text as NSString).range(of: "café", options: .backwards))
    XCTAssertEqual(context.passage(expanded: true).text, context.sentence)
    XCTAssertEqual(context.passage(expanded: true).selection, match)
  }

  func testTheUnderlineFollowsTheChosenOccurrenceInOneSentence() throws {
    let line = "A café near the 𐐀 river and a café by the beach."
    let story = Story(title: "Cafés", paragraphs: [line])
    let index = (line as NSString).range(of: "café", options: .backwards)
    let context = try XCTUnwrap(
      DefinitionContext(
        story: story, paragraph: 0, selection: "café", offset: index.location))
    XCTAssertEqual(index, context.sentenceRange)
    XCTAssertTrue(context.markedSentence.contains("a ⟦café⟧ by the beach"))
  }

  func testSelectedWordsInAnExcerptStillReferToTheOriginalOccurrence() throws {
    let story = Story(title: "Bass", paragraphs: [line])
    let excerpt = (line as NSString).range(of: "played the bass")
    let passage = Passage(id: 0, selected: excerpt)
    let text = try XCTUnwrap(passage.selection(in: story))
    let inner = (text as NSString).range(of: "bass")
    let offset = excerpt.location + inner.location
    let chosen = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "bass", offset: offset))
    XCTAssertEqual(chosen.sentence, "She played the bass.")
    let thread = AnswerThread(
      mode: .define, selection: chosen.word, paragraph: 0,
      turns: [.answer("A musical instrument.")], onDevice: true,
      definitionOffset: chosen.selectionRange.location)
    let prompt = thread.localPrompt(story, history: thread.turns + [.reader("What is the clue?")])
    XCTAssertTrue(prompt.contains("She played the ⟦bass⟧."))
    XCTAssertFalse(prompt.contains("caught"))
    XCTAssertEqual(chosen.occurrence, 1)
    XCTAssertNil(
      DefinitionContext(story: story, paragraph: 0, selection: "bass", offset: offset + 1))
    XCTAssertNil(
      Passage(id: 0, selected: NSRange(location: 0, length: Int.max)).selection(in: story))
    XCTAssertNil(Passage(id: 1, selected: excerpt).selection(in: story))
  }

  func testContextEndsWithTheLastSelectedSentence() throws {
    let story = Story(title: "Bass", paragraphs: [line])
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "bass. She"))
    XCTAssertEqual(context.sentence, "He caught a bass. She played the bass.")
    XCTAssertFalse(context.markedSentence.contains("Nobody"))
  }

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

  func testDeviceLookupStaysInTheDictionaryAfterSync() async throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let reader = AccountReader(preferences: UserDefaults(suiteName: directory.lastPathComponent)!)
    let library = Library(directory: directory)
    library.activate("a")
    reader.owner = "a"
    reader.library = library
    let story = Story(
      title: "River", paragraphs: [line], accountID: "a", sync: ReaderSync(article: "a1"))
    try library.add(story)
    let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: "bass"))
    let entry = try DefinitionRecord(context: context, answer: "A fish.", localOnly: true)
    try library.recordDefinition(entry, for: story)
    reader.transport = { _, path, _ in
      XCTFail("Unexpected request to \(path)")
      throw ReaderError.service
    }
    try await reader.flushDefinitions(story.id)
    XCTAssertEqual(
      DeviceDictionary.entries(library.stories, matching: "bass").map(\.lookup), [entry])
    XCTAssertTrue(library.stories[0].holdsUnsentWords)
    library.activate("b")
    XCTAssertTrue(DeviceDictionary.entries(library.stories, matching: "bass").isEmpty)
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

  func testWebOfflineAnswerStaysLocalOnIOS() throws {
    let story = Story(title: "Notes", paragraphs: [line])
    let json = Data(
      #"{"_id":"ans1","selection":"bass","paragraphIndex":0,"turns":[{"role":"assistant","content":"A fish."}],"keptAt":1,"model":"device:browser"}"#
        .utf8)
    let accountAnswer = try JSONDecoder().decode(AccountAnswer.self, from: json)
    let thread = accountAnswer.thread(in: story)
    XCTAssertTrue(thread.onDevice)
  }

  func testWordStudyDefinesEnglishWordsOfflineWithoutSignIn() async {
    let lookup = WordLookup()
    let reader = AccountReader()
    reader.transport = { _, path, _ in
      XCTFail("Unexpected network request to \(path)")
      throw ReaderError.unreachable
    }
    let story = Story(title: "John 1", paragraphs: ["In the beginning was the Word."])
    await lookup.define("beginning", reader, in: story, paragraph: 0)
    XCTAssertNil(lookup.definingProblem)
    XCTAssertEqual(lookup.localWord, "beginning")
    XCTAssertFalse(lookup.localMeanings.isEmpty)
  }
}
