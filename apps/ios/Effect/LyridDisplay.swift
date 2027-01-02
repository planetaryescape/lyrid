import React
import UIKit

@objc(LyridDisplay)
public final class LyridDisplay: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridDisplay" }

  @objc public static func requiresMainQueueSetup() -> Bool { true }

  @objc(setKeepAwake:)
  public func setKeepAwake(_ enabled: Bool) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }
}
