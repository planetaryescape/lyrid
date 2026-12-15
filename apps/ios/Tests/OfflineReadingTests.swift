import XCTest

@testable import Marginalia

@MainActor final class OfflineReadingTests: XCTestCase {
  private func requireGemma() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1")
    XCTAssertTrue(FileManager.default.fileExists(atPath: GemmaModel.file.path))
  }

  private func save(_ response: String, as name: String) {
    let attachment = XCTAttachment(string: response)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  func testOfflineCheckNeedsTheRequestedWord() async throws {
    try await OfflineCheck.run { _, _ in " Ready.\n" }
    for response in ["not ready", "Already", ""] {
      do {
        try await OfflineCheck.run { _, _ in response }
        XCTFail("Accepted \(response)")
      } catch LocalModelError.empty {}
    }
  }

  func testAppleUsesTheSelectedSentenceWithoutGemma() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_APPLE_CHECK"] == "1")
    try await OfflineCheck.apple()
    let story = Story(title: "Sound", paragraphs: ["She played the bass. He caught a bass."])
    let range = (story.paragraphs[0] as NSString).range(of: "bass", options: .backwards)
    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "bass", offset: range.location))
    let meanings = try await EnglishDictionary.shared.meanings(in: context)
    let reply = try await Insights.appleAnswer(
      instructions: Companion.definitionInstructions,
      input: Companion.definitionPrompt(context, meanings: meanings), definition: true)
    save(reply.text, as: "Apple on device")
    XCTAssertEqual(reply.source, "Apple Intelligence · On this device")
    XCTAssertTrue(reply.text.localizedCaseInsensitiveContains("fish"), reply.text)
    XCTAssertFalse(reply.text.localizedCaseInsensitiveContains("instrument"), reply.text)
  }

  func testAppleWritesOneDefinitionWithoutRepeatingThePassage() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_APPLE_CHECK"] == "1")
    for (word, sentence, clues) in [
      ("cormorant", "A cormorant stood on a post by the ramp.", ["seabird", "bird"]),
      ("bank", "We sat on the bank beside the water.", ["water", "shore", "river"]),
    ] {
      let story = Story(title: "The crossing", paragraphs: [sentence])
      let context = try XCTUnwrap(DefinitionContext(story: story, paragraph: 0, selection: word))
      let meanings = try await EnglishDictionary.shared.meanings(in: context)
      let reply = try await Insights.appleAnswer(
        instructions: Companion.definitionInstructions,
        input: Companion.definitionPrompt(context, meanings: meanings), definition: true)
      save(reply.text, as: word)
      XCTAssertTrue(
        clues.contains(where: { reply.text.localizedCaseInsensitiveContains($0) }), reply.text)
      XCTAssertFalse(reply.text.contains(sentence), reply.text)
      XCTAssertFalse(reply.text.contains("⟦"), reply.text)
      XCTAssertFalse(reply.text.contains("["), reply.text)
    }
  }

  func testGemmaUsesTheSelectedSentence() async throws {
    try requireGemma()
    try await OfflineCheck.gemma()
    let line = "He caught a bass. She played the bass."
    let story = Story(title: "Sound", paragraphs: [line])
    for (options, sense, excluded) in [
      (NSString.CompareOptions(), "fish", "instrument"), (.backwards, "instrument", "fish"),
    ] {
      let range = (line as NSString).range(of: "bass", options: options)
      let context = try XCTUnwrap(
        DefinitionContext(story: story, paragraph: 0, selection: "bass", offset: range.location))
      let meanings = try await EnglishDictionary.shared.meanings(in: context)
      let reply = try await Insights.localAnswer(
        instructions: Companion.definitionInstructions,
        input: Companion.definitionPrompt(context, meanings: meanings), definition: true)
      save(reply.text, as: context.sentence)
      XCTAssertTrue(reply.source.hasPrefix("Gemma 4"), reply.source)
      let entry = DefinitionContext.sense(reply.text)
      XCTAssertTrue(entry.localizedCaseInsensitiveContains(sense), reply.text)
      XCTAssertFalse(reply.text.localizedCaseInsensitiveContains(excluded), reply.text)
    }
  }

  func testGemmaExplainsTheSelectionAndAnswersTheFollowUp() async throws {
    try requireGemma()
    let story = Story(
      title: "The Ferry",
      paragraphs: [
        "Before dawn the harbour belongs to sound. A chain rubs on a bollard. Then a shutter lifts, and across the water, half a second later, another answers.",
        "He caught a bass. She played the bass. The fish was back in the water by the time the song ended.",
        "We counted 1,200 small crossings. At 2.50 each the cost was clear. What we could not put a price on was the value of knowing someone would be waiting on the other bank.",
      ])
    let thread = AnswerThread(mode: .ask, paragraph: 1)
    var history = [AnswerThread.Turn]()
    for (question, clue) in [
      ("What does this passage mean here? Explain it in a short paragraph.", "bass"),
      ("Which verb tells us this is a fish?", "caught"),
    ] {
      history.append(.reader(question))
      let input = thread.localPrompt(story, history: history)
      let reply = try await Insights.localAnswer(instructions: Insights.instructions, input: input)
      save(reply.text, as: question)
      XCTAssertTrue(reply.source.hasPrefix("Gemma 4"), reply.source)
      XCTAssertTrue(reply.text.localizedCaseInsensitiveContains(clue), reply.text)
      history.append(.answer(reply.text))
    }
  }

  func testCluesUseTheWordsBesideEachMeaning() {
    let evidence = Insights.wordClues(
      in: "They polished the seal. A seal slept on the rocks. The animal stayed all morning.",
      selection: "seal", question: "Which verb points to an animal?")
    XCTAssertTrue(evidence.contains("polished"))
    XCTAssertTrue(evidence.contains("slept"))
    XCTAssertFalse(evidence.contains("morning"))
    let simple = "The small ferry stopped at the wharf."
    XCTAssertEqual(Insights.wordClues(in: simple, selection: "", question: "Which verb?"), simple)
  }

  func testGemmaCanReturnAStructuredReading() async throws {
    try requireGemma()
    let text =
      "On Tuesday the ferry ran late and ticket sales fell. The delay must have caused the fall. If we keep to the timetable, every seat will sell."
    let comment = try await GemmaInsights.consider(
      instructions:
        "Ask one specific question about an unsupported inference. No reader notes are available.",
      prompt: text, notes: [])
    save(comment ?? "No comment", as: "Pencil")
    let closing = try await GemmaInsights.close(text)
    save(
      [closing.strongest, closing.weakest, closing.counterview, closing.question].joined(
        separator: "\n"), as: "Reflection")
    XCTAssertFalse(closing.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    XCTAssertEqual(closing.form, .argument)
    XCTAssertFalse(closing.weakest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  func testGemmaDoesNotInventAnArgumentForAScene() async throws {
    try requireGemma()
    let story =
      "Before dawn the harbour belongs to sound. A chain rubs on a bollard. Then a shutter lifts, and across the water, half a second later, another answers."
    let closing = try await GemmaInsights.close(story)
    save([closing.strongest, closing.question].joined(separator: "\n"), as: "Reading fiction")
    XCTAssertEqual(closing.form, .narrative)
    XCTAssertFalse(closing.question.isEmpty)
  }
}
