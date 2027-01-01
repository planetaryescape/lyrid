import Foundation

public final class IdentityTransportEngine {
  public static let maxResponseBytes = 65_536
  public static let maxNoteMutationRequestBytes = 2_097_152
  public static let maxNoteQueryRequestBytes = 65_536
  public static let maxNoteQueryResponseBytes = 16_777_216

  public enum RequestKind {
    case identityQuery
    case noteMutation
    case noteQuery
  }

  private let queue = DispatchQueue(label: "xyz.planetaryescape.lyrid.effectui.identity-transport")
  private let queueKey = DispatchSpecificKey<UInt8>()
  private let delegateQueue: OperationQueue
  private var requests: [String: IdentityRequest] = [:]
  private var invalidated = false

  public init() {
    delegateQueue = OperationQueue()
    delegateQueue.maxConcurrentOperationCount = 1
    delegateQueue.underlyingQueue = queue
    queue.setSpecific(key: queueKey, value: 1)
  }

  deinit { invalidate() }

  public var activeRequestCount: Int {
    synchronized { requests.count }
  }

  public static func queryURL(convexOrigin: String) -> URL? {
    requestURL(convexOrigin: convexOrigin, kind: .identityQuery)
  }

  private static func requestURL(convexOrigin: String, kind: RequestKind) -> URL? {
    guard
      let components = URLComponents(string: convexOrigin),
      let scheme = components.scheme,
      let host = components.host,
      !host.isEmpty,
      !host.contains("*"),
      components.port != 0,
      components.user == nil,
      components.password == nil,
      components.query == nil,
      components.fragment == nil,
      components.path.isEmpty,
      scheme == "https"
        || (scheme == "http"
          && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)),
      let origin = components.url
    else { return nil }
    return origin.appendingPathComponent(kind == .noteMutation ? "api/mutation" : "api/query")
  }

  public func startRequest(
    requestId: String,
    convexOrigin: String,
    authorization: String,
    clientVersion: String,
    body: String,
    maxBytes: Int,
    kind: RequestKind = .identityQuery,
    completion: @escaping ([String: Any]) -> Void
  ) {
    let complete: ([String: Any]) -> Void = { result in
      var reply = result
      if kind == .noteMutation {
        reply["mayHaveDispatched"] = result["code"] as? String != "invalid_request"
      }
      completion(reply)
    }
    synchronized {
      let responseLimit = kind == .noteQuery ? Self.maxNoteQueryResponseBytes : Self.maxResponseBytes
      guard !invalidated, requests[requestId] == nil, !requestId.isEmpty,
        requests.count < 8, (1...responseLimit).contains(maxBytes),
        kind != .noteQuery || !requests.values.contains(where: { $0.kind == .noteQuery }),
        let url = Self.requestURL(convexOrigin: convexOrigin, kind: kind),
        authorization.hasPrefix("Bearer "),
        !authorization.contains("\r"), !authorization.contains("\n"),
        !clientVersion.contains("\r"), !clientVersion.contains("\n")
      else {
        complete(["kind": "error", "code": "invalid_request"])
        return
      }

      if kind != .identityQuery {
        let requestLimit = kind == .noteQuery
          ? Self.maxNoteQueryRequestBytes : Self.maxNoteMutationRequestBytes
        let paths = kind == .noteQuery
          ? [
            "userNotes:listByArticle", "userNotes:getBody",
            "articleMetadata:headers", "readerBootstrap:get",
          ]
          : ["userNotes:create", "userNotes:update", "userNotes:remove"]
        guard body.utf8.count <= requestLimit,
          let envelope = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
          let path = envelope["path"] as? String,
          paths.contains(path),
          envelope["format"] as? String == "convex_encoded_json",
          let args = envelope["args"] as? [[String: Any]], args.count == 1
        else {
          complete(["kind": "error", "code": "invalid_request"])
          return
        }
      }

      let configuration = URLSessionConfiguration.ephemeral
      configuration.httpShouldSetCookies = false
      configuration.httpCookieAcceptPolicy = .never
      configuration.httpCookieStorage = nil
      configuration.urlCache = nil
      configuration.urlCredentialStorage = nil
      configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
      configuration.waitsForConnectivity = false
      let delegate = IdentityRequest(kind: kind, maxBytes: maxBytes) { [weak self] result in
        self?.finish(requestId: requestId, result: result)
      }
      let session = URLSession(
        configuration: configuration, delegate: delegate, delegateQueue: delegateQueue
      )
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
      request.httpMethod = "POST"
      request.httpShouldHandleCookies = false
      request.httpBody = Data(body.utf8)
      request.setValue(authorization, forHTTPHeaderField: "Authorization")
      request.setValue(clientVersion, forHTTPHeaderField: "Convex-Client")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
      delegate.session = session
      delegate.task = session.dataTask(with: request)
      delegate.completion = complete
      requests[requestId] = delegate
      delegate.task?.resume()
    }
  }

  public func cancelRequest(requestId: String) {
    synchronized {
      finish(requestId: requestId, result: ["kind": "error", "code": "cancelled"])
    }
  }

  public func invalidate() {
    synchronized {
      invalidated = true
      for requestId in Array(requests.keys) {
        finish(requestId: requestId, result: ["kind": "error", "code": "cancelled"])
      }
    }
  }

  private func finish(requestId: String, result: [String: Any]) {
    guard let request = requests.removeValue(forKey: requestId) else { return }
    request.task?.cancel()
    request.session?.invalidateAndCancel()
    request.completion?(result)
    request.completion = nil
  }

  private func synchronized<T>(_ operation: () -> T) -> T {
    if DispatchQueue.getSpecific(key: queueKey) != nil { return operation() }
    return queue.sync(execute: operation)
  }
}

private final class IdentityRequest: NSObject, URLSessionDataDelegate {
  let kind: IdentityTransportEngine.RequestKind
  var session: URLSession?
  var task: URLSessionDataTask?
  var completion: (([String: Any]) -> Void)?
  private let maxBytes: Int
  private let finish: ([String: Any]) -> Void
  private var body = Data()
  private var status: Int?

  init(
    kind: IdentityTransportEngine.RequestKind, maxBytes: Int,
    finish: @escaping ([String: Any]) -> Void
  ) {
    self.kind = kind
    self.maxBytes = maxBytes
    self.finish = finish
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
      completionHandler(.performDefaultHandling, nil)
    } else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      if let response = challenge.failureResponse as? HTTPURLResponse {
        finish(["kind": "response", "status": response.statusCode, "body": ""])
      }
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    urlSession(session, didReceive: challenge, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard completion != nil, let response = response as? HTTPURLResponse else {
      completionHandler(.cancel)
      return
    }
    status = response.statusCode
    if !(200..<300).contains(response.statusCode), response.statusCode != 560 {
      completionHandler(.cancel)
      finish(["kind": "response", "status": response.statusCode, "body": ""])
      return
    }
    if response.expectedContentLength > Int64(maxBytes) {
      completionHandler(.cancel)
      finish(["kind": "error", "code": "response_too_large"])
    } else {
      completionHandler(.allow)
    }
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data
  ) {
    guard completion != nil else { return }
    guard data.count <= maxBytes - body.count else {
      finish(["kind": "error", "code": "response_too_large"])
      return
    }
    body.append(data)
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?
  ) {
    guard completion != nil else { return }
    guard error == nil, let status else {
      finish(["kind": "error", "code": "network"])
      return
    }
    finish([
      "kind": "response", "status": status,
      "body": String(decoding: body, as: UTF8.self),
    ])
  }
}
