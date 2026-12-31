import Foundation

final class AuthURLSessionExchange: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<(HTTPURLResponse, Data), Error>?
  private var session: URLSession?
  private var response: HTTPURLResponse?
  private var body = Data()
  private var finished = false
  private let protocolClasses: [AnyClass]

  init(protocolClasses: [AnyClass]) {
    self.protocolClasses = protocolClasses
  }

  func run(_ request: URLRequest) async throws -> (HTTPURLResponse, Data) {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        lock.lock()
        defer { lock.unlock() }
        guard !finished else {
          continuation.resume(throwing: AuthTransportFailure.cancelled)
          return
        }
        self.continuation = continuation
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 30
        if !protocolClasses.isEmpty { configuration.protocolClasses = protocolClasses }
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        self.session = session
        session.dataTask(with: request).resume()
      }
    } onCancel: {
      self.finish(.failure(AuthTransportFailure.cancelled))
    }
  }

  private func finish(_ result: Result<(HTTPURLResponse, Data), Error>) {
    lock.lock()
    guard !finished else { lock.unlock(); return }
    finished = true
    let continuation = self.continuation
    let session = self.session
    self.continuation = nil
    self.session = nil
    body.removeAll()
    lock.unlock()
    session?.invalidateAndCancel()
    continuation?.resume(with: result)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let response = response as? HTTPURLResponse else {
      completionHandler(.cancel)
      finish(.failure(AuthTransportFailure.network))
      return
    }
    guard response.expectedContentLength <= Int64(AuthTransportEngine.maxBytes) else {
      completionHandler(.cancel)
      finish(.failure(AuthTransportFailure.responseTooLarge))
      return
    }
    lock.lock()
    self.response = response
    let finished = self.finished
    lock.unlock()
    completionHandler(finished ? .cancel : .allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.lock()
    guard !finished else { lock.unlock(); return }
    guard data.count <= AuthTransportEngine.maxBytes - body.count else {
      lock.unlock()
      finish(.failure(AuthTransportFailure.responseTooLarge))
      return
    }
    body.append(data)
    lock.unlock()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let response = self.response
    let body = self.body
    lock.unlock()
    if error != nil {
      finish(.failure(AuthTransportFailure.network))
    } else if let response {
      finish(.success((response, body)))
    } else {
      finish(.failure(AuthTransportFailure.network))
    }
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
    completionHandler(
      challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        ? .performDefaultHandling : .cancelAuthenticationChallenge,
      nil
    )
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    urlSession(session, didReceive: challenge, completionHandler: completionHandler)
  }
}
