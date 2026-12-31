import Foundation
import LocalAuthentication
import LyridEffect
import React
import XCTest

final class DeviceOwnerAuthenticationTests: XCTestCase {
  func testReactNativeModuleRegistrationAndFaceIDUsageDescription() {
    XCTAssertFalse(LyridDeviceOwnerAuthentication.requiresMainQueueSetup())
    XCTAssertEqual(LyridDeviceOwnerAuthentication.moduleName(), "LyridDeviceOwnerAuthentication")
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains(where: { $0 === LyridDeviceOwnerAuthentication.self }),
      "LyridDeviceOwnerAuthentication must be registered with RCTGetModuleClasses()"
    )
    let usage =
      Bundle(for: LyridDeviceOwnerAuthentication.self)
      .object(forInfoDictionaryKey: "NSFaceIDUsageDescription") as? String
    XCTAssertEqual(usage, "Unlock your downloaded reading when you are offline.")
  }

  func testEvaluatesDeviceOwnerAuthenticationPolicyAndApproves() {
    var created: [FakeAuthContext] = []
    let engine = DeviceOwnerAuthenticationEngine {
      let context = FakeAuthContext { _, _, reply in
        reply(true, nil)
      }
      created.append(context)
      return context
    }
    defer { engine.invalidate() }

    let result = run(engine, requestId: "approve-1", reason: "Read your account downloads offline")
    XCTAssertEqual(result["kind"] as? String, "approved")
    XCTAssertEqual(Array(result.keys), ["kind"])
    XCTAssertEqual(engine.activeRequestCount, 0)
    XCTAssertEqual(created.count, 1)
    XCTAssertEqual(created[0].evaluatedPolicy, .deviceOwnerAuthentication)
    XCTAssertEqual(created[0].evaluatedReason, "Read your account downloads offline")
  }

  func testClassifiesTypedRefusalsUnavailableAndCancellations() {
    let cases: [(Bool, Error?, String)] = [
      (false, LAError(.userCancel), "cancelled"),
      (false, LAError(.systemCancel), "cancelled"),
      (false, LAError(.appCancel), "cancelled"),
      (false, LAError(.passcodeNotSet), "unavailable"),
      (false, LAError(.biometryNotAvailable), "unavailable"),
      (false, LAError(.biometryNotEnrolled), "unavailable"),
      (false, LAError(.notInteractive), "unavailable"),
      (false, nil, "failed"),
      (false, LAError(.authenticationFailed), "failed"),
      (false, LAError(.biometryLockout), "failed"),
      (false, LAError(.invalidContext), "failed"),
      (true, LAError(.authenticationFailed), "failed"),
      (false, NSError(domain: "SyntheticDomain", code: 99, userInfo: [NSLocalizedDescriptionKey: "private-detail"]), "failed"),
    ]

    for (index, item) in cases.enumerated() {
      let engine = DeviceOwnerAuthenticationEngine {
        FakeAuthContext { _, _, reply in
          reply(item.0, item.1)
        }
      }
      let result = run(engine, requestId: "case-\(index)")
      XCTAssertEqual(result["kind"] as? String, "rejected", "case \(index)")
      XCTAssertEqual(result["reason"] as? String, item.2, "case \(index)")
      XCTAssertEqual(Set(result.keys), Set(["kind", "reason"]), "case \(index)")
      XCTAssertEqual(engine.activeRequestCount, 0, "case \(index)")
      engine.invalidate()
    }
  }

  func testCancelRequestInvalidatesContextAndIgnoresLateSuccess() {
    var created: [FakeAuthContext] = []
    let engine = DeviceOwnerAuthenticationEngine {
      let context = FakeAuthContext()
      created.append(context)
      return context
    }
    defer { engine.invalidate() }

    var firstResults: [[String: Any]] = []
    engine.evaluatePolicy(
      requestId: "req-1",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { firstResults.append($0) }

    XCTAssertEqual(engine.activeRequestCount, 1)
    XCTAssertEqual(created.count, 1)

    engine.cancelRequest(requestId: "req-1")
    XCTAssertEqual(created[0].invalidateCount, 1)
    XCTAssertEqual(engine.activeRequestCount, 0)
    XCTAssertEqual(firstResults.count, 1)
    XCTAssertEqual(firstResults[0]["kind"] as? String, "rejected")
    XCTAssertEqual(firstResults[0]["reason"] as? String, "cancelled")

    // Late success from the cancelled context must be ignored.
    created[0].deliver(true, nil)
    XCTAssertEqual(firstResults.count, 1)

    // A retry starts a fresh context and is unaffected by another late callback on req-1.
    var secondResults: [[String: Any]] = []
    engine.evaluatePolicy(
      requestId: "req-2",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { secondResults.append($0) }

    XCTAssertEqual(created.count, 2)
    created[0].deliver(true, nil)
    XCTAssertTrue(secondResults.isEmpty)

    created[1].deliver(true, nil)
    XCTAssertEqual(secondResults.count, 1)
    XCTAssertEqual(secondResults[0]["kind"] as? String, "approved")
    XCTAssertEqual(engine.activeRequestCount, 0)
  }

  func testReusedRequestIdAfterCancellationIgnoresLateSuccessFromPriorAttempt() {
    var created: [FakeAuthContext] = []
    let engine = DeviceOwnerAuthenticationEngine {
      let context = FakeAuthContext()
      created.append(context)
      return context
    }
    defer { engine.invalidate() }

    var firstResults: [[String: Any]] = []
    engine.evaluatePolicy(
      requestId: "reused-id",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { firstResults.append($0) }

    engine.cancelRequest(requestId: "reused-id")
    XCTAssertEqual(firstResults.count, 1)
    XCTAssertEqual(firstResults[0]["reason"] as? String, "cancelled")

    var secondResults: [[String: Any]] = []
    engine.evaluatePolicy(
      requestId: "reused-id",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { secondResults.append($0) }

    XCTAssertEqual(created.count, 2)

    // Late success from the cancelled first attempt must not approve the reused request ID.
    created[0].deliver(true, nil)
    XCTAssertEqual(firstResults.count, 1)
    XCTAssertTrue(secondResults.isEmpty)
    XCTAssertEqual(engine.activeRequestCount, 1)

    created[1].deliver(false, LAError(.authenticationFailed))
    XCTAssertEqual(secondResults.count, 1)
    XCTAssertEqual(secondResults[0]["kind"] as? String, "rejected")
    XCTAssertEqual(secondResults[0]["reason"] as? String, "failed")
    XCTAssertEqual(engine.activeRequestCount, 0)
  }

  func testInvalidateCancelsActiveRequestIgnoresLateSuccessAndRefusesFutureCalls() {
    var created: [FakeAuthContext] = []
    let engine = DeviceOwnerAuthenticationEngine {
      let context = FakeAuthContext()
      created.append(context)
      return context
    }

    var results: [[String: Any]] = []
    engine.evaluatePolicy(
      requestId: "in-flight",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { results.append($0) }

    engine.invalidate()
    XCTAssertEqual(created.count, 1)
    XCTAssertEqual(created[0].invalidateCount, 1)
    XCTAssertEqual(results.count, 1)
    XCTAssertEqual(results[0]["reason"] as? String, "cancelled")

    created[0].deliver(true, nil)
    XCTAssertEqual(results.count, 1)

    let afterInvalidate = run(engine, requestId: "after-invalidate")
    XCTAssertEqual(afterInvalidate["kind"] as? String, "rejected")
    XCTAssertEqual(afterInvalidate["reason"] as? String, "unavailable")
    XCTAssertEqual(created.count, 1)
  }

  func testRejectsConcurrentAndInvalidRequestsWithoutCreatingContext() {
    var created: [FakeAuthContext] = []
    let engine = DeviceOwnerAuthenticationEngine {
      let context = FakeAuthContext()
      created.append(context)
      return context
    }
    defer { engine.invalidate() }

    for invalid in [
      ("", DeviceOwnerAuthenticationEngine.supportedPolicy, "Read downloads"),
      ("bad-policy", "deviceOwnerAuthenticationWithBiometrics", "Read downloads"),
      ("blank-reason", DeviceOwnerAuthenticationEngine.supportedPolicy, "   \n"),
    ] {
      let result = run(engine, requestId: invalid.0, policy: invalid.1, reason: invalid.2)
      XCTAssertEqual(result["kind"] as? String, "rejected")
      XCTAssertEqual(result["reason"] as? String, "failed")
    }
    XCTAssertEqual(created.count, 0)

    var firstResult: [String: Any]?
    engine.evaluatePolicy(
      requestId: "first",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline"
    ) { firstResult = $0 }

    let secondResult = run(engine, requestId: "second")
    XCTAssertEqual(secondResult["kind"] as? String, "rejected")
    XCTAssertEqual(secondResult["reason"] as? String, "in_progress")
    XCTAssertEqual(created.count, 1)
    XCTAssertNil(firstResult)

    created[0].deliver(true, nil)
    XCTAssertEqual(firstResult?["kind"] as? String, "approved")
  }

  func testLiveBridgeUsesRealLAContextWithoutRejectingPromise() {
    let canEvaluate = LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    let module = LyridDeviceOwnerAuthentication()
    defer { module.invalidate() }

    let allowedReasons: Set<String> = canEvaluate ? ["cancelled", "unavailable"] : ["unavailable"]
    let completed = expectation(description: "live LAContext evaluation")
    module.evaluatePolicy(
      "live-1",
      policy: DeviceOwnerAuthenticationEngine.supportedPolicy,
      localizedReason: "Read your account downloads offline",
      resolve: { value in
        let dict = value as? [String: Any]
        XCTAssertEqual(dict?["kind"] as? String, "rejected")
        XCTAssertTrue(
          allowedReasons.contains(dict?["reason"] as? String ?? ""),
          "Expected reason in \(allowedReasons), got \(String(describing: dict?["reason"]))"
        )
        XCTAssertEqual(Set((dict ?? [:]).keys), Set(["kind", "reason"]))
        completed.fulfill()
      },
      reject: { _, _, _ in
        XCTFail("Native device-owner auth must resolve a bounded envelope instead of rejecting")
        completed.fulfill()
      }
    )
    if canEvaluate {
      module.cancelRequest("live-1")
    }
    wait(for: [completed], timeout: 5)
  }

  private func run(
    _ engine: DeviceOwnerAuthenticationEngine,
    requestId: String,
    policy: String = DeviceOwnerAuthenticationEngine.supportedPolicy,
    reason: String = "Read your account downloads offline"
  ) -> [String: Any] {
    let completed = expectation(description: "device-owner auth \(requestId)")
    var output: [String: Any] = [:]
    engine.evaluatePolicy(
      requestId: requestId,
      policy: policy,
      localizedReason: reason
    ) { result in
      output = result
      completed.fulfill()
    }
    wait(for: [completed], timeout: 5)
    return output
  }
}

private final class FakeAuthContext: DeviceOwnerAuthContext {
  private let handler: ((LAPolicy, String, @escaping @Sendable (Bool, Error?) -> Void) -> Void)?
  private var pendingReply: (@Sendable (Bool, Error?) -> Void)?
  private(set) var evaluatedPolicy: LAPolicy?
  private(set) var evaluatedReason: String?
  private(set) var invalidateCount = 0

  init(handler: ((LAPolicy, String, @escaping @Sendable (Bool, Error?) -> Void) -> Void)? = nil) {
    self.handler = handler
  }

  func evaluatePolicy(
    _ policy: LAPolicy,
    localizedReason: String,
    reply: @escaping @Sendable (Bool, Error?) -> Void
  ) {
    evaluatedPolicy = policy
    evaluatedReason = localizedReason
    pendingReply = reply
    handler?(policy, localizedReason, reply)
  }

  func invalidate() {
    invalidateCount += 1
  }

  func deliver(_ success: Bool, _ error: Error?) {
    pendingReply?(success, error)
  }
}
