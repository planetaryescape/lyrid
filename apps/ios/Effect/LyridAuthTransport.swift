import Foundation
import React

@objc(LyridAuthTransport)
public final class LyridAuthTransport: NSObject, RCTBridgeModule {
  private struct RequestScope: Equatable {
    let serverOrigin: String
    let sessionHandle: String
    let authBase: String
  }

  private struct TrackedRequest {
    let token: UUID
    let scope: RequestScope
    let attemptId: String?
    let task: Task<Void, Never>
  }

  private struct TrackedOperation {
    let scope: RequestScope
    let attemptId: String?
    let task: Task<Void, Never>
  }

  private let queue = DispatchQueue(label: "xyz.planetaryescape.lyrid.effectui.auth-transport")
  private let engine: AuthTransportEngine
  private var requests: [String: TrackedRequest] = [:]
  private var operations: [UUID: TrackedOperation] = [:]
  private var invalidated = false

  public override init() {
    let mirror = EffectShareConstants.keychainGroup.map {
      SharedKeychainClient(accessGroup: $0)
    }
    self.engine = AuthTransportEngine(mirrorKeychain: mirror)
    super.init()
  }

  public init(engine: AuthTransportEngine) {
    self.engine = engine
    super.init()
  }

  @objc public var methodQueue: DispatchQueue { queue }
  @objc public static func moduleName() -> String! { "LyridAuthTransport" }
  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(beginStagedAttempt:sessionHandle:authBase:resolve:reject:)
  public func beginStagedAttempt(
    _ serverOrigin: String, sessionHandle: String, authBase: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !invalidated else {
      reject("invalid_request", "Private auth attempt refused", nil)
      return
    }
    let engine = engine
    let token = UUID()
    let task = Task {
      do {
        let attemptId = try await engine.beginStagedAttempt(
          serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
        )
        if Task.isCancelled {
          await engine.discardStagedCredentials(
            attemptId: attemptId, serverOrigin: serverOrigin,
            sessionHandle: sessionHandle, authBase: authBase
          )
          reject("cancelled", "Private auth attempt could not be started", nil)
        } else {
          resolve(attemptId)
        }
      } catch {
        let code = (error as? AuthTransportFailure)?.rawValue ?? "cancelled"
        reject(code, "Private auth attempt could not be started", nil)
      }
      self.queue.async { self.operations.removeValue(forKey: token) }
    }
    operations[token] = TrackedOperation(
      scope: RequestScope(
        serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
      ),
      attemptId: nil, task: task
    )
  }

  @objc(sendRequest:serverOrigin:sessionHandle:authBase:url:method:body:resolve:reject:)
  public func sendRequest(
    _ requestId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    startRequest(
      requestId, attemptId: nil, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
      authBase: authBase, url: url, method: method, body: body, resolve: resolve, reject: reject
    )
  }

  @objc(sendStagedRequest:attemptId:serverOrigin:sessionHandle:authBase:url:method:body:resolve:reject:)
  public func sendStagedRequest(
    _ requestId: String, attemptId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    startRequest(
      requestId, attemptId: attemptId, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
      authBase: authBase, url: url, method: method, body: body, resolve: resolve, reject: reject
    )
  }

  private func startRequest(
    _ requestId: String, attemptId: String?, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !invalidated, requests[requestId] == nil, attemptId?.isEmpty != true else {
      reject("invalid_request", "Private auth request refused", nil)
      return
    }
    let engine = engine
    let token = UUID()
    let task = Task {
      do {
        let response: PrivateAuthResponse
        if let attemptId {
          response = try await engine.sendStaged(
            requestId: requestId, attemptId: attemptId, serverOrigin: serverOrigin,
            sessionHandle: sessionHandle, authBase: authBase, url: url, method: method, body: body
          )
        } else {
          response = try await engine.send(
            requestId: requestId, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
            authBase: authBase, url: url, method: method, body: body
          )
        }
        try Task.checkCancellation()
        resolve([
          "version": 1, "status": response.status, "url": response.url,
          "headers": response.headers, "bodyBase64": response.body.base64EncodedString(),
        ])
      } catch {
        let code = (error as? AuthTransportFailure)?.rawValue ?? "cancelled"
        reject(code, "Private auth request failed", nil)
      }
      self.queue.async {
        if self.requests[requestId]?.token == token {
          self.requests.removeValue(forKey: requestId)
        }
      }
    }
    requests[requestId] = TrackedRequest(
      token: token,
      scope: RequestScope(
        serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
      ),
      attemptId: attemptId, task: task
    )
  }

  @objc(commitStagedCredentials:serverOrigin:sessionHandle:authBase:resolve:reject:)
  public func commitStagedCredentials(
    _ attemptId: String, serverOrigin: String, sessionHandle: String, authBase: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !invalidated, !attemptId.isEmpty else {
      reject("invalid_request", "Private auth credentials could not be committed", nil)
      return
    }
    let engine = engine
    let token = UUID()
    let task = Task {
      do {
        try await engine.commitStagedCredentials(
          attemptId: attemptId, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
          authBase: authBase
        )
        resolve(nil)
      } catch {
        let code = (error as? AuthTransportFailure)?.rawValue ?? "cancelled"
        reject(code, "Private auth credentials could not be committed", nil)
      }
      self.queue.async { self.operations.removeValue(forKey: token) }
    }
    operations[token] = TrackedOperation(
      scope: RequestScope(
        serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
      ),
      attemptId: attemptId, task: task
    )
  }

  @objc(discardStagedCredentials:serverOrigin:sessionHandle:authBase:resolve:reject:)
  public func discardStagedCredentials(
    _ attemptId: String?, serverOrigin: String, sessionHandle: String, authBase: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    let scope = RequestScope(
      serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
    )
    let matching =
      requests.values.filter {
        $0.scope == scope && $0.attemptId != nil && (attemptId == nil || $0.attemptId == attemptId)
      }.map(\.task)
      + operations.values.filter {
        $0.scope == scope && (attemptId == nil || $0.attemptId == attemptId)
      }.map(\.task)
    for task in matching { task.cancel() }
    let engine = engine
    Task {
      await engine.discardStagedCredentials(
        attemptId: attemptId, serverOrigin: serverOrigin, sessionHandle: sessionHandle,
        authBase: authBase
      )
      for task in matching { await task.value }
      resolve(nil)
    }
  }

  @objc(cancelRequest:resolve:reject:)
  public func cancelRequest(
    _ requestId: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let task = requests[requestId]?.task
    task?.cancel()
    let engine = engine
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
    let scope = RequestScope(
      serverOrigin: serverOrigin, sessionHandle: sessionHandle, authBase: authBase
    )
    let pending =
      requests.values.filter { $0.scope == scope }.map(\.task)
      + operations.values.filter { $0.scope == scope }.map(\.task)
    for task in pending { task.cancel() }
    let engine = engine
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
    let pending = requests.values.map(\.task) + operations.values.map(\.task)
    for task in pending { task.cancel() }
    let engine = engine
    Task {
      await engine.invalidate()
      for task in pending { await task.value }
    }
  }
}
