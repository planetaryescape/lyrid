import XCTest

@testable import Marginalia

@MainActor final class OwnerToolsTests: XCTestCase {
  private var calls = [(kind: String, path: String, args: [String: Any])]()
  private var answers = [String: String]()
  private var refusals = [String: String]()

  override func setUp() async throws {
    answers = [
      "waitlist:listRequests":
        #"{"pending":[{"_id":"r1","email":"ada@example.org","name":"Ada","note":"Please","status":"pending","createdAt":0}],"recent":[{"_id":"r0","email":"bo@example.org","name":"Bo","status":"declined","createdAt":0,"decidedAt":86400000}]}"#,
      "waitlist:listInvites":
        #"[{"_id":"i1","email":"cy@example.org","createdAt":0,"expiresAt":1000000}]"#,
      "readers:list":
        #"[{"_id":"p1","email":"di@example.org","name":"","status":"active","deleting":false,"createdAt":0}]"#,
      "waitlist:approve":
        #"{"url":"https://reader.bhekani.com/join?code=x","email":"ada@example.org","expiresAt":5}"#,
      "waitlist:pendingCount": "2",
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

  func testListsWhoIsWaitingInvitedAndReading() async {
    let model = ReaderAccess()
    await model.load(account())
    XCTAssertEqual(model.pending.map(\.name), ["Ada"])
    XCTAssertEqual(
      model.recent.first?.decision, "bo@example.org · declined \(ReaderAccess.day(86_400_000))")
    XCTAssertEqual(model.people.first?.title, "di@example.org")
    let invite = model.invites.first
    XCTAssertEqual(
      invite?.detail(now: Date(timeIntervalSince1970: 999)), "Expires \(ReaderAccess.day(1_000_000))")
    XCTAssertEqual(
      invite?.detail(now: Date(timeIntervalSince1970: 1000)), "Expired \(ReaderAccess.day(1_000_000))")
  }

  func testApproveKeepsTheLinkOnScreenAndReloads() async throws {
    let account = account()
    let model = ReaderAccess()
    await model.load(account)
    await model.approve(try XCTUnwrap(model.pending.first), account)
    XCTAssertEqual(model.link?.email, "ada@example.org")
    XCTAssertEqual(model.link?.url.query(), "code=x")
    let sent = calls.first { $0.path == "waitlist:approve" }
    XCTAssertEqual(sent?.kind, "action")
    XCTAssertEqual(sent?.args["requestId"] as? String, "r1")
    XCTAssertEqual(calls.filter { $0.path == "readers:list" }.count, 2)
  }

  func testEachActionSendsItsOwnID() async throws {
    let account = account()
    let model = ReaderAccess()
    await model.load(account)
    await model.decline(try XCTUnwrap(model.pending.first), account)
    await model.revoke(try XCTUnwrap(model.invites.first), account)
    await model.allow(false, try XCTUnwrap(model.people.first), account)
    XCTAssertEqual(
      calls.first { $0.path == "waitlist:decline" }?.args["requestId"] as? String, "r1")
    XCTAssertEqual(
      calls.first { $0.path == "waitlist:revokeInvite" }?.args["inviteId"] as? String, "i1")
    let status = calls.first { $0.path == "readers:setStatus" }?.args
    XCTAssertEqual(status?["readerId"] as? String, "p1")
    XCTAssertEqual(status?["status"] as? String, "disabled")
  }

  func testServerReasonsAreShown() async {
    let account = account()
    let model = ReaderAccess()
    await model.load(account)
    refusals["waitlist:approve"] = "This request was already decided."
    await model.approve(model.pending[0], account)
    XCTAssertEqual(model.problem, "This request was already decided.")
    XCTAssertNil(model.link)
    refusals["readers:list"] = "Sign in to your private reader."
    await model.load(account)
    XCTAssertEqual(model.failure, "Only the owner can manage readers.")
    XCTAssertTrue(model.forbidden)
  }

  func testOwnerRowCountsPeopleAndOffersUnfinishedSetup() async {
    let account = account()
    let duties = OwnerDuties()
    await duties.load(account)
    XCTAssertEqual(duties.badge, "2 waiting")
    XCTAssertTrue(duties.unfinished)
    answers["waitlist:pendingCount"] = "0"
    answers["ownerSetup:status"] = #"{"step":"complete"}"#
    await duties.load(account)
    XCTAssertEqual(duties.badge, "")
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
