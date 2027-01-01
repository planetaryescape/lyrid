import Foundation
import React

@objc(LyridGuestTextPreparation)
public final class LyridGuestTextPreparation: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridGuestTextPreparation" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(prepareText:text:resolve:reject:)
  public func prepareText(
    _ title: String,
    text: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let prepared = GuestTextPreparation.prepare(title: title, text: text) else {
      resolve(NSNull())
      return
    }
    resolve(["title": prepared.title, "paragraphs": prepared.paragraphs])
  }
}
