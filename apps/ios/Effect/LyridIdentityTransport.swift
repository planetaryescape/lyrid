import Foundation
import React

@objc(LyridIdentityTransport)
public final class LyridIdentityTransport: NSObject, RCTBridgeModule {
  private let engine = IdentityTransportEngine()

  public static func moduleName() -> String! { "LyridIdentityTransport" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(startRequest:convexOrigin:authorization:clientVersion:body:maxBytes:resolve:reject:)
  public func startRequest(
    _ requestId: String, convexOrigin: String, authorization: String,
    clientVersion: String, body: String, maxBytes: NSNumber,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    engine.startRequest(
      requestId: requestId, convexOrigin: convexOrigin, authorization: authorization,
      clientVersion: clientVersion, body: body, maxBytes: maxBytes.intValue,
      completion: { resolve($0) }
    )
  }

  @objc(cancelRequest:)
  public func cancelRequest(_ requestId: String) {
    engine.cancelRequest(requestId: requestId)
  }

  @objc(startNoteMutation:convexOrigin:authorization:clientVersion:body:maxBytes:resolve:reject:)
  public func startNoteMutation(
    _ requestId: String, convexOrigin: String, authorization: String,
    clientVersion: String, body: String, maxBytes: NSNumber,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    engine.startRequest(
      requestId: requestId, convexOrigin: convexOrigin, authorization: authorization,
      clientVersion: clientVersion, body: body, maxBytes: maxBytes.intValue,
      kind: .noteMutation, completion: { resolve($0) }
    )
  }

  @objc(startNoteQuery:convexOrigin:authorization:clientVersion:body:maxBytes:resolve:reject:)
  public func startNoteQuery(
    _ requestId: String, convexOrigin: String, authorization: String,
    clientVersion: String, body: String, maxBytes: NSNumber,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    engine.startRequest(
      requestId: requestId, convexOrigin: convexOrigin, authorization: authorization,
      clientVersion: clientVersion, body: body, maxBytes: maxBytes.intValue,
      kind: .noteQuery, completion: { resolve($0) }
    )
  }

  @objc public func invalidate() {
    engine.invalidate()
  }
}
