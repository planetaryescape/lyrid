import Foundation
import React

@objc(LyridAuthTransport)
public final class LyridAuthTransport: NSObject, RCTBridgeModule {
  private let queue = DispatchQueue(label: "xyz.planetaryescape.lyrid.effectui.auth-transport")
  private let engine = AuthTransportEngine()
  private var requests: [String: (scope: String, task: Task<Void, Never>)] = [:]
  private var invalidated = false

  @objc public var methodQueue: DispatchQueue { queue }
  @objc public static func moduleName() -> String! { "LyridAuthTransport" }
  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(sendRequest:serverOrigin:sessionHandle:authBase:url:method:body:resolve:reject:)
  public func sendRequest(
    _ requestId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !invalidated, requests[requestId] == nil else {
      reject("invalid_request", "Private auth request refused", nil)
      return
    }
    let engine = engine
    let task = Task {
      do {
        let response = try await engine.send(
          requestId: requestId, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
          authBase: authBase, url: url, method: method, body: body
        )
        try Task.checkCancellation()
        resolve([
          "version": 1, "status": response.status, "url": response.url,
          "headers": response.headers, "bodyBase64": response.body.base64EncodedString(),
        ])
      } catch {
        let code = (error as? AuthTransportFailure)?.rawValue ?? "cancelled"
        reject(code, "Private auth request failed", nil)
      }
      self.queue.async { self.requests.removeValue(forKey: requestId) }
    }
    requests[requestId] = (serverOrigin + "\n" + sessionHandle, task)
  }

  @objc(cancelRequest:resolve:reject:)
  public func cancelRequest(
    _ requestId: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let task = requests[requestId]?.task
    task?.cancel()
    Task {
      await engine.cancel(requestId: requestId)
      resolve(nil)
    }
  }

  @objc(clearCredentials:sessionHandle:authBase:resolve:reject:)
  public func clearCredentials(
    _ serverOrigin: String, sessionHandle: String, authBase: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !invalidated else {
      reject("storage", "Private auth credentials could not be cleared", nil)
      return
    }
    let scope = serverOrigin + "\n" + sessionHandle
    let pending = requests.values.filter { $0.scope == scope }.map(\.task)
    for task in pending { task.cancel() }
    Task {
      do {
        try await engine.clearCredentials(
          serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
        )
        for task in pending { await task.value }
        resolve(nil)
      } catch {
        reject("storage", "Private auth credentials could not be cleared", nil)
      }
    }
  }

  @objc public func invalidate() {
    invalidated = true
    let pending = requests.values.map(\.task)
    for task in pending { task.cancel() }
    Task {
      await engine.invalidate()
      for task in pending { await task.value }
    }
  }
}
