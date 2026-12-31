import Foundation
import LyridEffect
import React
import XCTest

final class AuthTransportTests: XCTestCase {
  func testNativeModuleRegistration() {
    XCTAssertFalse(LyridAuthTransport.requiresMainQueueSetup())
    XCTAssertEqual(LyridAuthTransport.moduleName(), "LyridAuthTransport")
    XCTAssertTrue((RCTGetModuleClasses() ?? []).contains { $0 === LyridAuthTransport.self })
  }

  func testExactHttpsEndpointsAndMethods() {
    let origin = "https://synthetic.example.test"
    let base = origin + "/api/auth"
    for (path, method) in [
      ("/sign-in/email", "POST"), ("/two-factor/verify-totp", "POST"),
      ("/two-factor/verify-backup-code", "POST"), ("/ios-handoff/redeem", "POST"),
      ("/get-session", "GET"), ("/convex/token", "GET"), ("/sign-out", "POST"),
    ] {
      XCTAssertNotNil(AuthTransportEngine.validatedURL(
        serverOrigin: origin, authBase: base, url: base + path, method: method
      ))
      XCTAssertNil(AuthTransportEngine.validatedURL(
        serverOrigin: origin, authBase: base, url: base + path,
        method: method == "GET" ? "POST" : "GET"
      ))
    }
    for url in [
      base + "/get-session?token=synthetic", base + "/get-session#fragment",
      base + "/%67et-session", base + "/../auth/get-session",
      base + "//get-session", base + "/get-session/",
      "https://other.example.test/api/auth/get-session",
      "http://synthetic.example.test/api/auth/get-session",
      "https://user@synthetic.example.test/api/auth/get-session",
    ] {
      XCTAssertNil(AuthTransportEngine.validatedURL(
        serverOrigin: origin, authBase: base, url: url, method: "GET"
      ))
    }
  }

  func testPrivateCookiesRotatePersistAndClearWithoutEnteringBridgeResponse() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let handle = "synthetic-\(UUID().uuidString)"
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    cleanAfterTest(fixture, engine, [handle])
    try await fixture.clear(engine, handle)
    fixture.cookie = "__Secure-better-auth.two_factor=synthetic-challenge; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax"
    let challenge = try await fixture.send(engine, handle, "/sign-in/email")
    XCTAssertNil(challenge.headers["set-cookie"])
    XCTAssertEqual(fixture.requests.last?.value(forHTTPHeaderField: "Origin"), fixture.origin)
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-session; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
    _ = try await fixture.send(engine, handle, "/two-factor/verify-totp")
    XCTAssertTrue(fixture.requests.last?.value(forHTTPHeaderField: "Cookie")?.contains("synthetic-challenge") == true)
    await engine.invalidate()

    let restarted = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    cleanAfterTest(fixture, restarted, [handle])
    fixture.cookie = "__Secure-better-auth.two_factor=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"
    _ = try await fixture.send(restarted, handle, "/get-session")
    XCTAssertTrue(fixture.requests.last?.value(forHTTPHeaderField: "Cookie")?.contains("synthetic-session") == true)
    fixture.cookie = nil
    _ = try await fixture.send(restarted, handle, "/convex/token")
    XCTAssertFalse(fixture.requests.last?.value(forHTTPHeaderField: "Cookie")?.contains("synthetic-challenge") == true)
    try await fixture.clear(restarted, handle)
    _ = try await fixture.send(restarted, handle, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    await restarted.invalidate()
  }

  func testContainerIsolationAndUnsupportedCookies() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    let first = "synthetic-first-\(UUID().uuidString)"
    let second = "synthetic-second-\(UUID().uuidString)"
    cleanAfterTest(fixture, engine, [first, second])
    let ambient = HTTPCookie(properties: [
      .domain: URL(string: fixture.origin)!.host!, .path: "/",
      .name: "synthetic-ambient", .value: "synthetic-never-forward", .secure: "TRUE",
    ])!
    HTTPCookieStorage.shared.setCookie(ambient)
    defer { HTTPCookieStorage.shared.deleteCookie(ambient) }
    fixture.cookie = "better-auth.session_token=synthetic-unsupported; Path=/; HttpOnly"
    _ = try await fixture.send(engine, first, "/sign-in/email")
    fixture.cookie = nil
    _ = try await fixture.send(engine, first, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-private; Path=/; HttpOnly; Secure"
    _ = try await fixture.send(engine, first, "/sign-in/email")
    fixture.cookie = nil
    _ = try await fixture.send(engine, second, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    _ = try await fixture.send(engine, first, "/get-session")
    XCTAssertTrue(fixture.requests.last?.value(forHTTPHeaderField: "Cookie")?.contains("synthetic-private") == true)
    try await fixture.clear(engine, first)
    try await fixture.clear(engine, second)
    await engine.invalidate()
  }

  func testRedirectStatusIsReturnedWithoutSavingItsCookies() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    let handle = "synthetic-redirect-\(UUID().uuidString)"
    cleanAfterTest(fixture, engine, [handle])
    fixture.status = 302
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-redirect; Path=/; HttpOnly; Secure"
    let response = try await fixture.send(engine, handle, "/sign-in/email")
    XCTAssertEqual(response.status, 302)
    XCTAssertEqual(fixture.requests.count, 1)
    fixture.status = 200
    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    try await fixture.clear(engine, handle)
    await engine.invalidate()
  }

  func testOversizedBodyDoesNotCommitCookies() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    let handle = "synthetic-overflow-\(UUID().uuidString)"
    cleanAfterTest(fixture, engine, [handle])
    fixture.body = Data(repeating: 65, count: AuthTransportEngine.maxBytes)
    let exact = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(exact.body.count, AuthTransportEngine.maxBytes)
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-overflow; Path=/; HttpOnly; Secure"
    fixture.body = Data(repeating: 65, count: AuthTransportEngine.maxBytes + 1)
    do {
      _ = try await fixture.send(engine, handle, "/sign-in/email")
      XCTFail("An oversized response must fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .responseTooLarge)
    }
    fixture.body = Data("{}".utf8)
    fixture.declaredLength = AuthTransportEngine.maxBytes + 1
    do {
      _ = try await fixture.send(engine, handle, "/sign-in/email")
      XCTFail("An oversized declared length must fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .responseTooLarge)
    }
    fixture.declaredLength = nil
    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    try await fixture.clear(engine, handle)
    await engine.invalidate()
  }

  func testSharedCacheAndSavedHttpCredentialsAreNotUsed() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
    let handle = "synthetic-ambient-\(UUID().uuidString)"
    cleanAfterTest(fixture, engine, [handle])
    let url = URL(string: fixture.origin + "/api/auth/get-session")!
    let request = URLRequest(url: url)
    let cached = HTTPURLResponse(
      url: url, statusCode: 200, httpVersion: nil, headerFields: ["Cache-Control": "max-age=3600"]
    )!
    URLCache.shared.storeCachedResponse(
      CachedURLResponse(response: cached, data: Data("synthetic-cached".utf8)), for: request
    )
    defer { URLCache.shared.removeCachedResponse(for: request) }
    let response = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(response.body, Data("{}".utf8))
    XCTAssertEqual(fixture.requests.last?.cachePolicy, .reloadIgnoringLocalAndRemoteCacheData)
    let space = URLProtectionSpace(
      host: url.host!, port: 443, protocol: "https", realm: "synthetic",
      authenticationMethod: NSURLAuthenticationMethodHTTPBasic
    )
    let credential = URLCredential(
      user: "synthetic-user", password: "synthetic-never-use", persistence: .forSession
    )
    URLCredentialStorage.shared.setDefaultCredential(credential, for: space)
    defer { URLCredentialStorage.shared.remove(credential, for: space) }
    fixture.challenge = space
    do {
      _ = try await fixture.send(engine, handle, "/get-session")
      XCTFail("HTTP authentication challenges must be cancelled")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .network)
    }
    XCTAssertNotEqual(fixture.challengeDecision, "credential")
    XCTAssertEqual(fixture.requests.count, 2)
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Authorization"))
  }

  func testCancelAndClearFencePendingCookieResponses() async throws {
    for clear in [false, true] {
      let fixture = AuthFixture()
      defer { fixture.remove() }
      let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self])
      let handle = "synthetic-fence-\(UUID().uuidString)"
      cleanAfterTest(fixture, engine, [handle])
      let started = expectation(description: "Synthetic auth request started")
      fixture.hold = { started.fulfill() }
      fixture.cookie = "__Secure-better-auth.session_token=synthetic-stale; Path=/; HttpOnly; Secure"
      let operation = Task {
        try await engine.send(
          requestId: "synthetic-held", serverOrigin: fixture.origin, sessionHandle: handle,
          authBase: fixture.origin + "/api/auth",
          url: fixture.origin + "/api/auth/sign-in/email", method: "POST", body: "{}"
        )
      }
      await fulfillment(of: [started], timeout: 5)
      if clear {
        try await fixture.clear(engine, handle)
      } else {
        await engine.cancel(requestId: "synthetic-held")
      }
      switch await operation.result {
      case .success: XCTFail("Fenced request must not complete")
      case .failure: break
      }
      fixture.release()
      fixture.cookie = nil
      fixture.hold = nil
      _ = try await fixture.send(engine, handle, "/get-session")
      XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
      try await fixture.clear(engine, handle)
      await engine.invalidate()
    }
  }

  private func cleanAfterTest(
    _ fixture: AuthFixture, _ engine: AuthTransportEngine, _ handles: [String]
  ) {
    addTeardownBlock {
      await engine.invalidate()
      let cleaner = AuthTransportEngine()
      for handle in handles {
        do { try await fixture.clear(cleaner, handle) }
        catch { XCTFail("Synthetic cookie cleanup failed") }
      }
      await cleaner.invalidate()
    }
  }
}

private final class AuthFixture: @unchecked Sendable {
  let origin = "https://synthetic-\(UUID().uuidString.lowercased()).example.test"
  private let lock = NSLock()
  private var observed: [URLRequest] = []
  var cookie: String?
  var body = Data("{}".utf8)
  var status = 200
  var declaredLength: Int?
  var challenge: URLProtectionSpace?
  private(set) var challengeDecision: String?
  private var challengeSender: AuthFixtureChallengeSender?
  var hold: (() -> Void)?
  private var pending: (() -> Void)?

  var requests: [URLRequest] {
    lock.lock()
    defer { lock.unlock() }
    return observed
  }

  init() {
    AuthFixtureProtocol.register(URL(string: origin)!.host!) { [self] request, client, protocolInstance in
      lock.lock()
      observed.append(request)
      let cookie = cookie
      let body = body
      let hold = hold
      if let challenge {
        let sender = AuthFixtureChallengeSender { [self] decision in
          lock.lock()
          challengeDecision = decision
          lock.unlock()
          client.urlProtocol(protocolInstance, didFailWithError: URLError(.userAuthenticationRequired))
        }
        challengeSender = sender
        lock.unlock()
        client.urlProtocol(
          protocolInstance,
          didReceive: URLAuthenticationChallenge(
            protectionSpace: challenge, proposedCredential: nil, previousFailureCount: 0,
            failureResponse: nil, error: nil, sender: sender
          )
        )
        return
      }
      var headers = ["Content-Type": "application/json"]
      if let cookie { headers["Set-Cookie"] = cookie }
      if let declaredLength { headers["Content-Length"] = String(declaredLength) }
      if status == 302 { headers["Location"] = origin + "/outside-auth" }
      let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
      let finish = {
        client.urlProtocol(protocolInstance, didReceive: response, cacheStoragePolicy: .notAllowed)
        client.urlProtocol(protocolInstance, didLoad: body)
        client.urlProtocolDidFinishLoading(protocolInstance)
      }
      if hold != nil { pending = finish }
      lock.unlock()
      if let hold { hold() } else { finish() }
    }
  }

  func remove() {
    AuthFixtureProtocol.remove(URL(string: origin)!.host!)
    lock.lock()
    challengeSender = nil
    pending = nil
    lock.unlock()
  }

  func release() {
    lock.lock()
    let finish = pending
    pending = nil
    lock.unlock()
    finish?()
  }

  func send(
    _ engine: AuthTransportEngine, _ handle: String, _ path: String
  ) async throws -> PrivateAuthResponse {
    let read = path == "/get-session" || path == "/convex/token"
    return try await engine.send(
      requestId: UUID().uuidString, serverOrigin: origin, sessionHandle: handle,
      authBase: origin + "/api/auth", url: origin + "/api/auth" + path,
      method: read ? "GET" : "POST", body: read ? nil : "{}"
    )
  }

  func clear(_ engine: AuthTransportEngine, _ handle: String) async throws {
    try await engine.clearCredentials(
      serverOrigin: origin, sessionHandle: handle, authBase: origin + "/api/auth"
    )
  }
}

private final class AuthFixtureChallengeSender: NSObject, URLAuthenticationChallengeSender {
  private let answer: (String) -> Void

  init(_ answer: @escaping (String) -> Void) { self.answer = answer }

  func use(_ credential: URLCredential, for challenge: URLAuthenticationChallenge) {
    answer("credential")
  }

  func continueWithoutCredential(for challenge: URLAuthenticationChallenge) { answer("continue") }
  func cancel(_ challenge: URLAuthenticationChallenge) { answer("cancelled") }
  func performDefaultHandling(for challenge: URLAuthenticationChallenge) { answer("default") }
  func rejectProtectionSpaceAndContinue(with challenge: URLAuthenticationChallenge) { answer("reject") }
}

private final class AuthFixtureProtocol: URLProtocol, @unchecked Sendable {
  typealias Handler = (URLRequest, URLProtocolClient, URLProtocol) -> Void
  private static let lock = NSLock()
  private static var handlers: [String: Handler] = [:]

  static func register(_ host: String, _ handler: @escaping Handler) {
    lock.lock()
    defer { lock.unlock() }
    handlers[host] = handler
  }

  static func remove(_ host: String) {
    lock.lock()
    defer { lock.unlock() }
    handlers.removeValue(forKey: host)
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    Self.lock.lock()
    let handler = Self.handlers[request.url?.host ?? ""]
    Self.lock.unlock()
    if let client, let handler { handler(request, client, self) }
  }

  override func stopLoading() {}
}
