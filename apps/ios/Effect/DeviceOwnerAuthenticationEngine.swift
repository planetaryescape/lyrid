import Foundation
import LocalAuthentication

public protocol DeviceOwnerAuthContext: AnyObject {
  func evaluatePolicy(
    _ policy: LAPolicy,
    localizedReason: String,
    reply: @escaping @Sendable (Bool, Error?) -> Void
  )
  func invalidate()
}

extension LAContext: DeviceOwnerAuthContext {}

public final class DeviceOwnerAuthenticationEngine {
  public static let supportedPolicy = "deviceOwnerAuthentication"

  private struct ActiveRequest {
    let token: UUID
    let id: String
    let context: DeviceOwnerAuthContext
    let completion: ([String: Any]) -> Void
  }

  private let queue = DispatchQueue(
    label: "xyz.planetaryescape.lyrid.effectui.device-owner-auth"
  )
  private let makeContext: () -> DeviceOwnerAuthContext
  private var activeRequest: ActiveRequest?
  private var invalidated = false

  public init(makeContext: @escaping () -> DeviceOwnerAuthContext = { LAContext() }) {
    self.makeContext = makeContext
  }

  deinit {
    invalidate()
  }

  public var activeRequestCount: Int {
    queue.sync { activeRequest == nil ? 0 : 1 }
  }

  private enum StartDecision {
    case start(UUID, DeviceOwnerAuthContext)
    case reject(String)
  }

  public func evaluatePolicy(
    requestId: String,
    policy: String,
    localizedReason: String,
    completion: @escaping ([String: Any]) -> Void
  ) {
    let decision: StartDecision = queue.sync {
      if invalidated {
        return .reject("unavailable")
      }
      guard !requestId.isEmpty,
        policy == Self.supportedPolicy,
        !localizedReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else {
        return .reject("failed")
      }
      if activeRequest != nil {
        return .reject("in_progress")
      }
      let token = UUID()
      let context = makeContext()
      activeRequest = ActiveRequest(
        token: token,
        id: requestId,
        context: context,
        completion: completion
      )
      return .start(token, context)
    }

    switch decision {
    case .reject(let reason):
      completion(Self.rejected(reason))
    case .start(let token, let context):
      context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: localizedReason) {
        [weak self] success, error in
        self?.finish(token: token, result: Self.classifyOutcome(success: success, error: error))
      }
    }
  }

  public func cancelRequest(requestId: String) {
    let cancelled: ActiveRequest? = queue.sync {
      guard activeRequest?.id == requestId else { return nil }
      let current = activeRequest
      activeRequest = nil
      return current
    }
    cancel(cancelled)
  }

  public func invalidate() {
    let cancelled: ActiveRequest? = queue.sync {
      invalidated = true
      let current = activeRequest
      activeRequest = nil
      return current
    }
    cancel(cancelled)
  }

  private func cancel(_ cancelled: ActiveRequest?) {
    guard let cancelled else { return }
    cancelled.context.invalidate()
    cancelled.completion(Self.rejected("cancelled"))
  }

  private func finish(token: UUID, result: [String: Any]) {
    let finished: ActiveRequest? = queue.sync {
      guard activeRequest?.token == token else { return nil }
      let current = activeRequest
      activeRequest = nil
      return current
    }
    finished?.completion(result)
  }

  private static func classifyOutcome(success: Bool, error: Error?) -> [String: Any] {
    if success, error == nil {
      return ["kind": "approved"]
    }
    guard let laError = error as? LAError else {
      return rejected("failed")
    }
    switch laError.code {
    case .userCancel, .systemCancel, .appCancel:
      return rejected("cancelled")
    case .passcodeNotSet, .biometryNotAvailable, .biometryNotEnrolled, .notInteractive:
      return rejected("unavailable")
    default:
      return rejected("failed")
    }
  }

  private static func rejected(_ reason: String) -> [String: Any] {
    ["kind": "rejected", "reason": reason]
  }
}
