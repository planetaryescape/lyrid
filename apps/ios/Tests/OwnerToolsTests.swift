import XCTest

@testable import Marginalia

@MainActor final class OwnerToolsTests: XCTestCase {
  private var calls = [(kind: String, path: String, args: [String: Any])]()
  private var answers = [String: String]()
  private var refusals = [String: String]()

  override func setUp() async throws {
    answers = [
      "readers:list":
        #"[{"_id":"p1","email":"di@example.org","name":"","status":"active","deleting":false,"createdAt":0}]"#,
      "ownerSetup:status": #"{"step":"security"}"#,
    ]
  }

  private func account() -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak self] kind, path, args in
      guard let self else { throw ReaderError.service }
      calls.append((kind, path, args))
      if let reason = refusals[path] { throw Refusal(reason: reason) }
      return Data((answers[path] ?? "null").utf8)
    }
    return account
  }

  func testListsReadersAndSendsTheRightID() async throws {
    let account = account()
    let model = ReaderAccess()
    await model.load(account)
    XCTAssertEqual(model.people.first?.title, "di@example.org")
    await model.allow(false, try XCTUnwrap(model.people.first), account)
    let status = calls.first { $0.path == "readers:setStatus" }?.args
    XCTAssertEqual(status?["readerId"] as? String, "p1")
    XCTAssertEqual(status?["status"] as? String, "disabled")
    XCTAssertEqual(calls.filter { $0.path == "readers:list" }.count, 2)
    XCTAssertFalse(calls.contains { $0.path.hasPrefix("waitlist:") })
  }

  func testServerReasonsAreShown() async {
    let account = account()
    let model = ReaderAccess()
    await model.load(account)
    refusals["readers:setStatus"] = "This reader is deleting their account."
    await model.allow(false, model.people[0], account)
    XCTAssertEqual(model.problem, "This reader is deleting their account.")
    refusals["readers:list"] = "Sign in to your private reader."
    await model.load(account)
    XCTAssertEqual(model.failure, "Only the owner can manage readers.")
    XCTAssertTrue(model.forbidden)
  }

  func testOwnerRowOffersUnfinishedSetup() async {
    let account = account()
    let duties = OwnerDuties()
    await duties.load(account)
    XCTAssertTrue(duties.unfinished)
    answers["ownerSetup:status"] = #"{"step":"complete"}"#
    await duties.load(account)
    XCTAssertFalse(duties.unfinished)
  }

  func testSetupFollowsTheServerStep() async {
    let account = account()
    let steps = OwnerSteps()
    answers["ownerSetup:status"] = #"{"step":"available"}"#
    await steps.load(account)
    XCTAssertEqual(steps.step, .available)
    answers["ownerSetup:status"] = #"{"step":"security"}"#
    await steps.begin(account)
    XCTAssertEqual(steps.step, .security)
    answers["ownerSetup:status"] = #"{"step":"library"}"#
    await steps.reviewed(account)
    XCTAssertEqual(steps.step, .library)
    refusals["ownerSetup:finish"] = "Review your sign-in options before finishing setup."
    let refused = await steps.finish(account)
    XCTAssertFalse(refused)
    XCTAssertEqual(steps.problem, "Review your sign-in options before finishing setup.")
    refusals = [:]
    answers["ownerSetup:status"] = #"{"step":"complete"}"#
    let done = await steps.finish(account)
    XCTAssertTrue(done)
    XCTAssertEqual(steps.step, .complete)
    XCTAssertNil(steps.problem)
  }
}
