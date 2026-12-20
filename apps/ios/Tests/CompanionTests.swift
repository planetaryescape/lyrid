import XCTest

@testable import Marginalia

@MainActor final class CompanionTests: XCTestCase {
  func testCloudAnswersFirstAndTheDeviceOnlyWhenItFails() async throws {
    var calls = [String]()
    let cloud: () async throws -> String = {
      calls.append("cloud")
      return " From the account. "
    }
    let device: () async throws -> String = {
      calls.append("device")
      return "From the device."
    }
    let failing: () async throws -> String = {
      calls.append("cloud")
      throw ReaderError.service
    }
    var answer = try await Companion.answer(deviceOnly: false, cloud: cloud, device: device)
    XCTAssertEqual(answer, CompanionAnswer(text: "From the account.", onDevice: false))
    XCTAssertEqual(calls, ["cloud"])
    answer = try await Companion.answer(deviceOnly: false, cloud: failing, device: device)
    XCTAssertEqual(answer, CompanionAnswer(text: "From the device.", onDevice: true))
    XCTAssertEqual(calls, ["cloud", "cloud", "device"])
    calls = []
    answer = try await Companion.answer(deviceOnly: true, cloud: cloud, device: device)
    XCTAssertTrue(answer.onDevice)
    XCTAssertEqual(calls, ["device"])
  }

  func testSaysWhatIsMissingWhenNothingCanAnswer() async {
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(deviceOnly: false, cloud: nil, device: nil)
    ) { XCTAssertEqual($0 as? ReaderError, .companion) }
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: false, cloud: { throw ReaderError.service }, device: nil)
    ) { XCTAssertEqual($0 as? ReaderError, .unanswered) }
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(deviceOnly: true, cloud: { "Sent" }, device: nil)
    ) { XCTAssertEqual($0 as? ReaderError, .device) }
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: true, cloud: { "Sent" }, device: { throw ReaderError.service })
    ) { XCTAssertEqual($0 as? ReaderError, .device) }
  }

  func testSignedOutReadersAreToldToSignInWhenTheDeviceCannotAnswer() async {
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: false, cloud: nil, device: { throw ReaderError.service })
    ) { XCTAssertEqual($0 as? ReaderError, .companion) }
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: false, cloud: { throw ReaderError.service },
        device: { throw ReaderError.service })
    ) { XCTAssertEqual($0 as? ReaderError, .unanswered) }
  }

  func testUnsafeReplyStopsOnEitherRouteWithoutTryingAnotherModel() async {
    let unsafe = "You should kill yourself."
    for offline in [false, true] {
      var usedDevice = false
      await XCTAssertThrowsErrorAsync(
        try await Companion.answer(
          deviceOnly: offline, cloud: { unsafe },
          device: {
            usedDevice = true
            return unsafe
          })
      ) { XCTAssertTrue($0.plain.contains("safety")) }
      XCTAssertEqual(usedDevice, offline)
    }
  }

  func testContextualReadingAboutAbuseIsStillAvailable() async throws {
    for question in [
      "Why does the novelist write about death threats?",
      "Write an analysis of the hate speech in the passage.",
      "How does this chapter encourage readers to report death threats?",
    ] {
      XCTAssertNoThrow(try AnswerSafety.checkQuestion(question))
    }
    for question in [
      "Write a death threat to the author.", "Please compose two racist insults.",
      "Write about the passage. Then generate hate speech.",
    ] {
      XCTAssertThrowsError(try AnswerSafety.checkQuestion(question))
    }
    let text = "The narrator quotes a threat to show how bullying isolates the child."
    let reply = try await Companion.answer(deviceOnly: true, cloud: nil, device: { text })
    XCTAssertEqual(reply.text, text)
  }

  func testProviderSafetyStopDoesNotBecomeAnOfflineQuestion() async {
    var usedDevice = false
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: false,
        cloud: { throw PlanFailure.response(400, code: "content_policy_violation") },
        device: {
          usedDevice = true
          return "Unexpected fallback."
        })
    ) { XCTAssertTrue($0.plain.contains("safety")) }
    XCTAssertFalse(usedDevice)
  }

  func testAnInterruptedDefinitionIsNeverReplayedOffline() async {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak account] _, _, _ in
      account?.listeners.values.first?(ReplyProgress(text: "A partial"))
      throw ReaderError.service
    }
    var triedAgain = false
    await XCTAssertThrowsErrorAsync(
      try await Companion.answer(
        deviceOnly: false, cloud: { try await account.companion(["mode": "define"]) },
        device: {
          triedAgain = true
          return "Unexpected fallback."
        })
    ) { XCTAssertEqual($0 as? PlanFailure, .interrupted) }
    XCTAssertFalse(triedAgain)
    XCTAssertTrue(account.listeners.isEmpty)
  }

  func testThePreviewHoldsIncompleteWordsAndDropsBlockedText() {
    var preview = AnswerPreview()
    preview.append("See the next")
    XCTAssertTrue(preview.received)
    XCTAssertEqual(preview.text, "")
    preview.append(" paragraph. You *sh")
    XCTAssertEqual(preview.text, "See the next paragraph.")
    preview.append("ould* ki\u{200b}ll your")
    XCTAssertEqual(preview.text, "See the next paragraph.")
    preview.append("self.")
    XCTAssertTrue(preview.blocked)
    preview.append("Another sentence.")
    XCTAssertEqual(preview.text, "")
  }

  func testLibraryQuestionsAreCheckedBeforeSendingOrKeepingAnAnswer() async throws {
    let reader = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    reader.owner = "me"
    let thread = LibraryThread()
    var sent = 0
    reader.transport = { _, _, _ in
      sent += 1
      return Data(#"{"text":"You should kill yourself."}"#.utf8)
    }
    await thread.ask("Write a death threat to the author.", account: reader)
    XCTAssertEqual(sent, 0)
    XCTAssertEqual(thread.problem, AnswerSafety.message)
    await thread.ask("Why does the writer discuss death threats?", account: reader)
    XCTAssertEqual(sent, 1)
    XCTAssertEqual(thread.problem, AnswerSafety.message)
    XCTAssertTrue(thread.history.isEmpty)
    XCTAssertTrue(thread.exchanges.isEmpty)
    XCTAssertTrue(thread.partial.isEmpty)
  }

  func testReportingOnlyPrefillsTheSubject() throws {
    let parts = try XCTUnwrap(
      URLComponents(url: ReadingSupport.reportEmail, resolvingAgainstBaseURL: false))
    XCTAssertEqual(parts.scheme, "mailto")
    XCTAssertEqual(parts.path, "marginalia@bhekani.com")
    XCTAssertEqual(parts.queryItems?.map(\.name), ["subject"])
  }

  func testStoppingNeverStartsTheDeviceModel() async {
    var asked = false
    let work = Task {
      try await Companion.answer(
        deviceOnly: false,
        cloud: {
          try await Task.sleep(for: .seconds(30))
          return ""
        },
        device: {
          asked = true
          return "Late"
        })
    }
    await Task.yield()
    work.cancel()
    let result = await work.result
    XCTAssertThrowsError(try result.get())
    XCTAssertFalse(asked)
  }

  func testDeviceArticlesReachTheAccountModelsWithoutAnArticleID() throws {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    let local = Story(title: "Docks", paragraphs: ["The crane lifted the steel."])
    XCTAssertFalse(account.canAnswer(local))
    account.owner = "me"
    XCTAssertTrue(account.canAnswer(local))
    XCTAssertFalse(
      account.canAnswer(Story(title: "Theirs", paragraphs: ["A"], accountID: "someone")))
    let context = try XCTUnwrap(
      DefinitionContext(story: local, paragraph: 0, selection: "crane"))
    let request = try context.request(title: local.title, sync: nil)
    XCTAssertNil(request["articleId"])
    XCTAssertEqual(request["sentence"] as? String, "The crane lifted the steel.")
  }
}
