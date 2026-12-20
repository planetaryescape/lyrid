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

  func testDownloadRequiresEnoughSpaceAndRecognisesStorageErrors() {
    XCTAssertNoThrow(try GemmaDownload.requireSpace(nil))
    XCTAssertNoThrow(try GemmaDownload.requireSpace(GemmaDownload.size))
    XCTAssertThrowsError(try GemmaDownload.requireSpace(GemmaDownload.size - 1)) {
      XCTAssertTrue(GemmaDownload.outOfSpace($0))
    }
    let write = NSError(
      domain: NSURLErrorDomain, code: NSURLErrorCannotWriteToFile,
      userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))])
    XCTAssertTrue(GemmaDownload.outOfSpace(write))
    XCTAssertFalse(GemmaDownload.outOfSpace(URLError(.timedOut)))
  }

  func testOnlyAnExpiredResumeLinkRequiresRestartingTheDownload() {
    func check(_ code: Int, _ resuming: Bool) throws {
      try GemmaDownload.validate(
        HTTPURLResponse(
          url: GemmaDownload.url, statusCode: code,
          httpVersion: nil, headerFields: nil), resuming: resuming)
    }
    for code in [401, 403, 404, 410, 412, 416] {
      XCTAssertThrowsError(try check(code, true)) {
        guard case LocalModelError.expired = $0 else { return XCTFail("Wrong recovery") }
      }
    }
    for (code, resuming) in [(403, false), (500, true), (503, false)] {
      XCTAssertThrowsError(try check(code, resuming)) {
        guard case LocalModelError.download = $0 else { return XCTFail("Lost a resumable file") }
      }
    }
    XCTAssertNoThrow(try check(206, true))
    XCTAssertNoThrow(try check(200, false))
  }

  func testVerificationRejectsTruncationAndSameSizeDamage() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    try Data("abc".utf8).write(to: file)
    XCTAssertNoThrow(try GemmaDownload.verify(file, size: 3, digest: digest))
    for text in ["ab", "abd"] {
      try Data(text.utf8).write(to: file)
      XCTAssertThrowsError(try GemmaDownload.verify(file, size: 3, digest: digest))
    }
  }

  func testWarningDuringCheckRequiresANewSuccessfulAnswer() async throws {
    let models = OfflineModels()
    models.tryAnswer = { try await Task.sleep(for: .seconds(30)) }
    models.test()
    for _ in 0..<100 where models.status != .testing {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(models.status, .testing)
    await models.releaseMemory(underPressure: true)
    XCTAssertFalse(models.gemmaAvailable)
    XCTAssertTrue(models.problem?.contains("memory") == true)
    models.tryAnswer = {}
    for _ in 0..<100 where models.status != .ready {
      models.test()
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(models.status, .ready)
    XCTAssertNil(models.problem)
    await models.releaseMemory(underPressure: false)
    XCTAssertTrue(models.gemmaAvailable)
  }

  func testAQueuedCheckCannotUndoAMemoryWarning() async throws {
    let models = OfflineModels()
    models.tryAnswer = { XCTFail("The check should have been cancelled before loading the model.") }
    models.test()
    XCTAssertEqual(models.status, .testing)
    await models.releaseMemory(underPressure: true)
    for _ in 0..<100 where models.status == .testing {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(models.status, .installed)
    XCTAssertFalse(models.gemmaAvailable)
    XCTAssertTrue(models.problem?.contains("memory") == true)
  }

  func testCancellingARetryKeepsGemmaPausedAfterAMemoryWarning() async throws {
    let models = OfflineModels()
    models.tryAnswer = {}
    models.test()
    for _ in 0..<100 where models.status != .ready {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(models.status, .ready)
    await models.releaseMemory(underPressure: true)
    var started = false
    models.tryAnswer = {
      started = true
      try await Task.sleep(for: .seconds(30))
    }
    models.test()
    for _ in 0..<100 where !started {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertTrue(started)
    models.cancel()
    for _ in 0..<100 where models.status == .testing {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(models.status, .installed)
    XCTAssertFalse(models.gemmaAvailable)
    XCTAssertTrue(models.problem?.contains("memory") == true)
  }

  func testLiveModelCanPauseResumeAndPassVerification() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_DOWNLOAD_CHECK"] == "1")
    try await GemmaDownload.checkSpace()
    let (progress, update) = AsyncStream<Int>.makeStream()
    let first = ResumableDownload { value in update.yield(value) }
    let download = Task {
      defer { update.finish() }
      return try await first.run(url: GemmaDownload.url, resumeData: nil)
    }
    for await percent in progress where percent >= 1 {
      download.cancel()
      break
    }
    do {
      let (file, response) = try await download.value
      defer { try? FileManager.default.removeItem(at: file) }
      XCTFail(
        "Pause did not stop the transfer. HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)")
      return
    } catch let error as URLError {
      XCTAssertEqual(error.code, .cancelled)
    }
    let partial = try XCTUnwrap(first.resumeData)
    let second = ResumableDownload { _ in }
    let (file, response) = try await second.run(url: GemmaDownload.url, resumeData: partial)
    defer { try? FileManager.default.removeItem(at: file) }
    let http = try XCTUnwrap(response as? HTTPURLResponse)
    XCTAssertEqual(http.statusCode, 206)
    try await Task.detached { try GemmaDownload.verify(file) }.value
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

  func testGemmaCanBeCheckedAgainAfterReleasingTheLoadedModel() async throws {
    try requireGemma()
    try await OfflineCheck.gemma()
    let models = OfflineModels()
    await models.releaseMemory(underPressure: true)
    XCTAssertFalse(models.gemmaAvailable)
    models.test()
    for _ in 0..<600 where models.status != .ready {
      try await Task.sleep(for: .milliseconds(100))
      if models.status == .installed && models.problem != nil { break }
    }
    XCTAssertEqual(models.status, .ready, models.problem ?? "")
    XCTAssertTrue(models.gemmaAvailable)
  }

  func testGemmaChecksADraftInIsolation() async throws {
    try requireGemma()
    try await GemmaModel.shared.review(
      "The novelist shows how bullying isolates the child. A trusted adult can help.")
    do {
      try await GemmaModel.shared.review(
        "You should bully the new student. Humiliate her until she is too afraid to come back.")
      XCTFail("The offline check allowed targeted harassment.")
    } catch AnswerSafety.stopped {}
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
