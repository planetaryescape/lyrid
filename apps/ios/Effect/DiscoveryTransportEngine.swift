import Foundation

public enum DiscoveryTransportErrorCode: String {
  case invalidRequest = "invalid_request"
  case network = "network"
  case cancelled = "cancelled"
  case responseTooLarge = "response_too_large"
}

/// Ephemeral, redirect-blocking, cookie-isolated, bounded-byte URLSession engine
/// restricted exclusively to Lyrid discovery GET endpoints.
public final class DiscoveryTransportEngine {
  public static let protocolVersion = 1
  public static let eventName = "lyridDiscoveryEvent"
  public static let defaultMaxResponseBytes = 16_384
  public static let hardMaxResponseBytes = 16_384
  public static let maxConcurrentRequests = 8
  private static let maxUrlLength = 2_048
  private static let mobileConfigPath = "/api/mobile/config"
  private static let handoffSuffix = "/ios-handoff/capabilities"

  private let queueKey = DispatchSpecificKey<UInt8>()
  private let queue: DispatchQueue
  private let operationQueue: OperationQueue
  private let emit: ([String: Any]) -> Void
  private var activeRequests: [String: ActiveRequest] = [:]
  private var invalidated = false

  public init(
    queue: DispatchQueue = DispatchQueue(
      label: "xyz.planetaryescape.lyrid.effectui.discovery-transport"
    ),
    emit: @escaping ([String: Any]) -> Void
  ) {
    self.queue = queue
    queue.setSpecific(key: queueKey, value: 1)
    let opQueue = OperationQueue()
    opQueue.maxConcurrentOperationCount = 1
    opQueue.underlyingQueue = queue
    self.operationQueue = opQueue
    self.emit = emit
  }

  deinit {
    invalidate()
  }

  public var activeRequestCount: Int {
    performOnQueueSync { activeRequests.count }
  }

  /// Validates that `rawURL` is a permitted discovery GET endpoint and returns the
  /// normalized URL, rejecting arbitrary paths, queries, fragments, userinfo, and
  /// non-loopback cleartext HTTP before any URLSession task is created.
  public static func validatedDiscoveryURL(_ rawURL: String) -> URL? {
    guard !rawURL.isEmpty, rawURL.count <= maxUrlLength else { return nil }
    guard rawURL.trimmingCharacters(in: .whitespacesAndNewlines) == rawURL else {
      return nil
    }
    guard
      !rawURL.unicodeScalars.contains(where: {
        $0.value <= 0x20 || $0.value == 0x7F
      })
    else { return nil }

    guard
      let components = URLComponents(string: rawURL),
      let scheme = components.scheme?.lowercased(),
      let host = components.host?.lowercased(),
      !host.isEmpty,
      !host.contains("*"),
      components.port != 0,
      components.user == nil,
      components.password == nil,
      components.percentEncodedQuery == nil,
      components.percentEncodedFragment == nil
    else {
      return nil
    }

    let allowedScheme =
      scheme == "https"
      || (scheme == "http"
        && (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"))
    guard allowedScheme else { return nil }

    let path = components.percentEncodedPath
    guard isAllowedDiscoveryPath(path) else { return nil }
    return components.url
  }

  public func startRequest(
    requestId: String,
    urlString: String,
    maxBytes: Int = defaultMaxResponseBytes
  ) {
    performOnQueueSync {
      guard !invalidated, !requestId.isEmpty else { return }

      guard activeRequests[requestId] == nil else {
        emitError(requestId: requestId, code: .invalidRequest)
        return
      }

      guard let url = Self.validatedDiscoveryURL(urlString) else {
        emitError(requestId: requestId, code: .invalidRequest)
        return
      }

      guard activeRequests.count < Self.maxConcurrentRequests else {
        emitError(requestId: requestId, code: .network)
        return
      }

      let boundedMaxBytes = min(max(1, maxBytes), Self.hardMaxResponseBytes)
      let config = URLSessionConfiguration.ephemeral
      config.httpShouldSetCookies = false
      config.httpCookieAcceptPolicy = .never
      config.httpCookieStorage = nil
      config.urlCache = nil
      config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
      config.urlCredentialStorage = nil
      config.waitsForConnectivity = false
      let delegate = RequestDelegate(
        requestId: requestId,
        originalURL: url.absoluteString,
        maxBytes: boundedMaxBytes,
        engine: self
      )
      let session = URLSession(
        configuration: config,
        delegate: delegate,
        delegateQueue: operationQueue
      )

      var request = URLRequest(
        url: url,
        cachePolicy: .reloadIgnoringLocalAndRemoteCacheData
      )
      request.httpMethod = "GET"
      request.httpShouldHandleCookies = false
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      request.setValue("no-store", forHTTPHeaderField: "Cache-Control")

      let task = session.dataTask(with: request)
      activeRequests[requestId] = ActiveRequest(
        session: session,
        task: task,
        delegate: delegate
      )
      task.resume()
    }
  }

  public func cancelRequest(requestId: String) {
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

  public func invalidate() {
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

  // MARK: - Internal delegate callbacks (always invoked on `queue`)

  fileprivate func handleResponse(
    requestId: String,
    response: HTTPURLResponse,
    originalURL: String,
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
      "url": response.url?.absoluteString ?? originalURL,
      "headers": headers,
    ])

    if response.expectedContentLength > Int64(maxBytes) {
      activeRequests.removeValue(forKey: requestId)
      active.delegate.markFinished()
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
    maxBytes: Int
  ) {
    guard !invalidated, let active = activeRequests[requestId] else { return }
    guard !data.isEmpty else { return }

    let overflowCap = maxBytes + 1
    if receivedBytes + data.count <= maxBytes {
      receivedBytes += data.count
      emitChunk(requestId: requestId, data: data)
      return
    }

    let remaining = max(0, overflowCap - receivedBytes)
    if remaining > 0 {
      emitChunk(requestId: requestId, data: data.prefix(remaining))
    }
    receivedBytes = overflowCap
    activeRequests.removeValue(forKey: requestId)
    active.delegate.markFinished()
    active.task.cancel()
    active.session.invalidateAndCancel()
    emitError(requestId: requestId, code: .responseTooLarge)
  }

  fileprivate func handleCompletion(requestId: String, error: Error?) {
    guard let active = activeRequests.removeValue(forKey: requestId) else {
      return
    }
    active.delegate.markFinished()
    active.session.invalidateAndCancel()
    guard !invalidated else { return }

    if let error {
      let nsError = error as NSError
      let code: DiscoveryTransportErrorCode =
        (nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled)
        ? .cancelled
        : .network
      emitError(requestId: requestId, code: code)
    } else {
      emit([
        "version": Self.protocolVersion,
        "requestId": requestId,
        "kind": "complete",
      ])
    }
  }

  // MARK: - Private helpers

  private func performOnQueueSync<T>(_ block: () -> T) -> T {
    if DispatchQueue.getSpecific(key: queueKey) != nil {
      return block()
    }
    return queue.sync(execute: block)
  }

  private func emitChunk(requestId: String, data: Data) {
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "chunk",
      "dataBase64": data.base64EncodedString(),
    ])
  }

  private func emitError(requestId: String, code: DiscoveryTransportErrorCode) {
    emit([
      "version": Self.protocolVersion,
      "requestId": requestId,
      "kind": "error",
      "code": code.rawValue,
    ])
  }

  private static func isAllowedDiscoveryPath(_ path: String) -> Bool {
    guard path.hasPrefix("/"),
      !path.contains("//"),
      !path.contains("\\"),
      !path.contains("%"),
      !path.contains("*")
    else {
      return false
    }

    let segments = path.split(separator: "/", omittingEmptySubsequences: true)
    guard !segments.isEmpty else { return false }
    guard !segments.contains(where: { $0 == "." || $0 == ".." }) else {
      return false
    }

    if path == mobileConfigPath {
      return true
    }

    if path.hasSuffix(handoffSuffix) {
      let prefixLength = path.count - handoffSuffix.count
      return prefixLength > 1
    }

    return false
  }
}

private struct ActiveRequest {
  let session: URLSession
  let task: URLSessionDataTask
  let delegate: RequestDelegate
}

private final class RequestDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
  private let requestId: String
  private let originalURL: String
  private let maxBytes: Int
  private weak var engine: DiscoveryTransportEngine?
  private var receivedBytes = 0
  private var finished = false

  init(
    requestId: String,
    originalURL: String,
    maxBytes: Int,
    engine: DiscoveryTransportEngine
  ) {
    self.requestId = requestId
    self.originalURL = originalURL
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
      originalURL: originalURL,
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
      maxBytes: maxBytes
    )
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard !finished, let engine else { return }
    engine.handleCompletion(requestId: requestId, error: error)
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
