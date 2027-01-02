import Foundation
import React

@objc(LyridEnglishDictionary)
public final class LyridEnglishDictionary: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridEnglishDictionary" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(meanings:resolve:reject:)
  public func meanings(
    _ request: Any?,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      let meanings = try EnglishDictionaryLookup.meanings(request)
      resolve(["kind": "meanings", "meanings": meanings])
    } catch EnglishDictionaryLookup.LookupError.invalidRequest {
      resolve(["kind": "error", "reason": "invalid_request"])
    } catch {
      resolve(["kind": "error", "reason": "unavailable"])
    }
  }
}
