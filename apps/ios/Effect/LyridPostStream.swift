import Foundation
import React

enum PostStreamErrorCode: String {
  case invalidRequest = "invalid_request"
  case network
  case cancelled
  case responseTooLarge = "response_too_large"
}

final class PostStreamEngine {
  static let protocolVersion = 1
  static let eventName = "lyridPostStreamEvent"
  static let hardMaxBytes = 2_000_000
  private static let maxConcurrentRequests = 8

  private let queueKey = DispatchSpecificKey<UInt8>()
  private let queue: DispatchQueue
  private let operationQueue: OperationQueue
  private let emit: ([String: Any]) -> Void
  private var activeRequests: [String: ActiveRequest] = [:]
  private var invalidated = false

  init(
    queue: DispatchQueue = DispatchQueue(
      label: "xyz.planetaryescape.lyrid.effectui.post-stream"
    ),
    emit: @escaping ([String: Any]) -> Void
  ) {
    self.queue = queue
    queue.setSpecific(key: queueKey, value: 1)
    let operations = OperationQueue()
    operations.maxConcurrentOperationCount = 1
    operations.underlyingQueue = queue
    self.operationQueue = operations
    self.emit = emit
  }

  deinit {
    invalidate()
  }

  func startRequest(
    requestId: String,
    urlString: String,
    headers: [String: String],
    body: String,
    maxBytes: Int
  ) {
    performOnQueueSync {
      guard !invalidated, !requestId.isEmpty else { return }
      guard activeRequests[requestId] == nil else {
        emitError(requestId: requestId, code: .invalidRequest)
        return
      }
      guard
        let url = URL(string: urlString),
        let scheme = url.scheme?.lowercased(),
        scheme == "https" || scheme == "http"
      else {
        emitError(requestId: requestId, code: .invalidRequest)
        return
      }
      guard activeRequests.count < Self.maxConcurrentRequests else {
        emitError(requestId: requestId, code: .network)
        return
      }

      let boundedMaxBytes = min(max(1, maxBytes), Self.hardMaxBytes)
      let configuration = URLSessionConfiguration.ephemeral
      configuration.httpShouldSetCookies = false
      configuration.httpCookieAcceptPolicy = .never
      configuration.httpCookieStorage = nil
      configuration.urlCache = nil
      configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
      configuration.urlCredentialStorage = nil
      configuration.waitsForConnectivity = false
      configuration.timeoutIntervalForRequest = 180
      configuration.timeoutIntervalForResource = 190

      let delegate = RequestDelegate(
        requestId: requestId,
        maxBytes: boundedMaxBytes,
        engine: self
      )
      let session = URLSession(
        configuration: configuration,
        delegate: delegate,
        delegateQueue: operationQueue
      )

      var request = URLRequest(
        url: url,
        cachePolicy: .reloadIgnoringLocalAndRemoteCacheData
      )
      request.httpMethod = "POST"
      request.httpShouldHandleCookies = false
      request.allHTTPHeaderFields = headers
      request.httpBody = Data(body.utf8)
      request.timeoutInterval = 180

      let task = session.dataTask(with: request)
      activeRequests[requestId] = ActiveRequest(
        session: session,
        task: task,
        delegate: delegate
      )
      task.resume()
    }
  }

  func cancelRequest(requestId: String) {
    performOnQueueSync {
      guard let active = activeRequests.removeValue(forKey: requestId) else {
        return
      }
      active.delegate.markFinished()
      active.task.cancel()
      active.session.invalidateAndCancel()
      if !invalidated {
        emitError(requestId: requestId, code: .cancelled)
      }
    }
  }

  func invalidate() {
    performOnQueueSync {
      guard !invalidated else { return }
      invalidated = true
      let requests = activeRequests.values
      activeRequests.removeAll()
      for active in requests {
        active.delegate.markFinished()
        active.task.cancel()
        active.session.invalidateAndCancel()
      }
    }
  }

  fileprivate func handleResponse(
    requestId: String,
    response: HTTPURLResponse,
    maxBytes: Int
  ) -> URLSession.ResponseDisposition {
    guard !invalidated, let active = activeRequests[requestId] else {
      return .cancel
    }

    var headers: [String: String] = [:]
    for (rawKey, rawValue) in response.allHeaderFields {
      guard let key = rawKey as? String else { continue }
      headers[key.lowercased()] = (rawValue as? String) ?? String(describing: rawValue)
    }
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "response",
      "status": response.statusCode,
      "headers": headers,
    ])

    if response.expectedContentLength > Int64(maxBytes) {
      activeRequests.removeValue(forKey: requestId)
      active.delegate.markFinished()
      active.task.cancel()
      active.session.invalidateAndCancel()
      emitError(requestId: requestId, code: .responseTooLarge)
      return .cancel
    }
    return .allow
  }

  fileprivate func handleData(
    requestId: String,
    data: Data,
    receivedBytes: inout Int,
    maxBytes: Int,
    decode: (Data, Bool) -> String
  ) {
    guard !invalidated, let active = activeRequests[requestId] else { return }
    guard !data.isEmpty else { return }

    let overflowCap = maxBytes + 1
    if receivedBytes + data.count <= maxBytes {
      receivedBytes += data.count
      emitChunk(requestId: requestId, text: decode(data, false))
      return
    }

    let remaining = max(0, maxBytes - receivedBytes)
    if remaining > 0 {
      receivedBytes += remaining
      emitChunk(requestId: requestId, text: decode(Data(data.prefix(remaining)), false))
    }
    receivedBytes = overflowCap
    activeRequests.removeValue(forKey: requestId)
    active.delegate.markFinished()
    active.task.cancel()
    active.session.invalidateAndCancel()
    emitError(requestId: requestId, code: .responseTooLarge)
  }

  fileprivate func handleCompletion(
    requestId: String,
    error: Error?,
    flush: () -> String
  ) {
    guard let active = activeRequests.removeValue(forKey: requestId) else {
      return
    }
    active.delegate.markFinished()
    active.session.invalidateAndCancel()
    guard !invalidated else { return }

    if let error {
      let nsError = error as NSError
      let code: PostStreamErrorCode =
        (nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled)
        ? .cancelled
        : .network
      emitError(requestId: requestId, code: code)
      return
    }

    emitChunk(requestId: requestId, text: flush())
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "complete",
    ])
  }

  private func performOnQueueSync<T>(_ block: () -> T) -> T {
    if DispatchQueue.getSpecific(key: queueKey) != nil {
      return block()
    }
    return queue.sync(execute: block)
  }

  private func emitChunk(requestId: String, text: String) {
    guard !text.isEmpty else { return }
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "chunk",
      "text": text,
    ])
  }

  private func emitError(requestId: String, code: PostStreamErrorCode) {
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "error",
      "code": code.rawValue,
    ])
  }
}

private struct ActiveRequest {
  let session: URLSession
  let task: URLSessionDataTask
  let delegate: RequestDelegate
}

private final class RequestDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
  private let requestId: String
  private let maxBytes: Int
  private weak var engine: PostStreamEngine?
  private var receivedBytes = 0
  private var pending = Data()
  private var finished = false

  init(requestId: String, maxBytes: Int, engine: PostStreamEngine) {
    self.requestId = requestId
    self.maxBytes = maxBytes
    self.engine = engine
  }

  func markFinished() {
    finished = true
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleAuthChallenge(challenge, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleAuthChallenge(challenge, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard !finished, let engine, let httpResponse = response as? HTTPURLResponse else {
      completionHandler(.cancel)
      return
    }
    let disposition = engine.handleResponse(
      requestId: requestId,
      response: httpResponse,
      maxBytes: maxBytes
    )
    completionHandler(disposition)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard !finished, let engine else { return }
    engine.handleData(
      requestId: requestId,
      data: data,
      receivedBytes: &receivedBytes,
      maxBytes: maxBytes,
      decode: { data, final in self.decodeUTF8(data, final: final) }
    )
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard !finished, let engine else { return }
    engine.handleCompletion(
      requestId: requestId,
      error: error,
      flush: { self.decodeUTF8(Data(), final: true) }
    )
  }

  private func decodeUTF8(_ data: Data, final: Bool) -> String {
    pending.append(data)
    guard !pending.isEmpty else { return "" }
    if final {
      let text = String(decoding: pending, as: UTF8.self)
      pending.removeAll(keepingCapacity: false)
      return text
    }
    let count = pending.count
    for trim in 0...min(3, count) {
      let end = count - trim
      if end == 0 { return "" }
      if let text = String(data: Data(pending.prefix(end)), encoding: .utf8) {
        pending.removeFirst(end)
        return text
      }
    }
    let text = String(decoding: pending, as: UTF8.self)
    pending.removeAll(keepingCapacity: false)
    return text
  }

  private func handleAuthChallenge(
    _ challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    completionHandler(.cancelAuthenticationChallenge, nil)
  }
}

@objc(LyridPostStream)
public final class LyridPostStream: RCTEventEmitter {
  private let queue = DispatchQueue(
    label: "xyz.planetaryescape.lyrid.effectui.post-stream"
  )
  private lazy var engine = PostStreamEngine(queue: queue) { [weak self] event in
    guard let self, self.isObserving else { return }
    self.sendEvent(withName: PostStreamEngine.eventName, body: event)
  }
  private var isObserving = false

  @objc public override var methodQueue: DispatchQueue {
    queue
  }

  @objc public override static func requiresMainQueueSetup() -> Bool {
    false
  }

  public override func supportedEvents() -> [String]! {
    [PostStreamEngine.eventName]
  }

  public override func startObserving() {
    isObserving = true
  }

  public override func stopObserving() {
    isObserving = false
  }

  @objc(startRequest:url:headers:body:maxBytes:)
  public func startRequest(
    _ requestId: String,
    url: String,
    headers: [String: String],
    body: String,
    maxBytes: NSNumber
  ) {
    engine.startRequest(
      requestId: requestId,
      urlString: url,
      headers: headers,
      body: body,
      maxBytes: maxBytes.intValue
    )
  }

  @objc(cancelRequest:)
  public func cancelRequest(_ requestId: String) {
    engine.cancelRequest(requestId: requestId)
  }

  public override func invalidate() {
    isObserving = false
    engine.invalidate()
    super.invalidate()
  }
}
