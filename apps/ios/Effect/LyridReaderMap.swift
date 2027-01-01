import Foundation
import React

@objc(LyridReaderMap)
public final class LyridReaderMap: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridReaderMap" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(matchParagraphs:resolve:reject:)
  public func matchParagraphs(
    _ request: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(ReaderMapMatching.match(request))
  }
}
