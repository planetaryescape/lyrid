import Foundation
import React

@objc(LyridDeviceOwnerAuthentication)
public final class LyridDeviceOwnerAuthentication: NSObject, RCTBridgeModule {
  private let engine = DeviceOwnerAuthenticationEngine()

  public static func moduleName() -> String! { "LyridDeviceOwnerAuthentication" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(evaluatePolicy:policy:localizedReason:resolve:reject:)
  public func evaluatePolicy(
    _ requestId: String,
    policy: String,
    localizedReason: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    engine.evaluatePolicy(
      requestId: requestId,
      policy: policy,
      localizedReason: localizedReason,
      completion: { resolve($0) }
    )
  }

  @objc(cancelRequest:)
  public func cancelRequest(_ requestId: String) {
    engine.cancelRequest(requestId: requestId)
  }

  @objc public func invalidate() {
    engine.invalidate()
  }
}
