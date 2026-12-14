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
