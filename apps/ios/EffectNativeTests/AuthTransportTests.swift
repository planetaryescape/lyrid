import Foundation
import LyridEffect
import React
import Security
import XCTest

final class AuthTransportTests: XCTestCase {
  func testNativeModuleRegistration() {
    XCTAssertFalse(LyridAuthTransport.requiresMainQueueSetup())
    XCTAssertEqual(LyridAuthTransport.moduleName(), "LyridAuthTransport")
    XCTAssertTrue((RCTGetModuleClasses() ?? []).contains { $0 === LyridAuthTransport.self })
    let module = LyridAuthTransport()
    defer { module.invalidate() }
    for selector in [
      NSSelectorFromString("beginStagedAttempt:sessionHandle:authBase:resolve:reject:"),
      NSSelectorFromString("sendRequest:serverOrigin:sessionHandle:authBase:url:method:body:resolve:reject:"),
      NSSelectorFromString("sendStagedRequest:attemptId:serverOrigin:sessionHandle:authBase:url:method:body:resolve:reject:"),
      NSSelectorFromString("commitStagedCredentials:serverOrigin:sessionHandle:authBase:resolve:reject:"),
      NSSelectorFromString("discardStagedCredentials:serverOrigin:sessionHandle:authBase:resolve:reject:"),
      NSSelectorFromString("cancelRequest:resolve:reject:"),
      NSSelectorFromString("clearCredentials:sessionHandle:authBase:resolve:reject:"),
    ] {
      XCTAssertTrue(module.responds(to: selector), "Missing bridge selector \(selector)")
    }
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
      if path == "/sign-out" {
        XCTAssertNil(AuthTransportEngine.validatedURL(
          serverOrigin: origin, authBase: base, url: base + path, method: method, staged: true
        ))
      } else {
        XCTAssertNotNil(AuthTransportEngine.validatedURL(
          serverOrigin: origin, authBase: base, url: base + path, method: method, staged: true
        ))
      }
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

  func testStagedSignInIsolatesCookiesFromKeychainUntilExplicitCommit() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let handle = "synthetic-staged-\(UUID().uuidString)"
    addTeardownBlock { await engine.invalidate() }

    fixture.cookie = "__Secure-better-auth.session_token=synthetic-owner-a; Path=/; HttpOnly; Secure"
    _ = try await fixture.send(engine, handle, "/sign-in/email")
    fixture.cookie = "__Secure-better-auth.two_factor=synthetic-stale-challenge; Path=/; HttpOnly; Secure"
    _ = try await fixture.send(engine, handle, "/two-factor/verify-totp")
    let keychainOpsBeforeStaged = keychain.totalCalls

    let attemptId = try await fixture.beginStaged(engine, handle)
    XCTAssertNotNil(UUID(uuidString: attemptId))
    fixture.cookie = "__Secure-better-auth.two_factor=synthetic-challenge-b; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax"
    let step1 = try await fixture.sendStaged(engine, handle, attemptId, "/sign-in/email")
    XCTAssertNil(step1.headers["set-cookie"])
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))

    fixture.cookie = "__Secure-better-auth.session_token=synthetic-owner-b; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
    _ = try await fixture.sendStaged(engine, handle, attemptId, "/two-factor/verify-totp")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.two_factor=synthetic-challenge-b"
    )

    fixture.cookie = "__Secure-better-auth.two_factor=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"
    _ = try await fixture.sendStaged(engine, handle, attemptId, "/get-session")
    let sentDuringStaged = fixture.requests.last?.value(forHTTPHeaderField: "Cookie") ?? ""
    XCTAssertTrue(sentDuringStaged.contains("synthetic-owner-b"))
    XCTAssertFalse(sentDuringStaged.contains("synthetic-owner-a"))
    XCTAssertEqual(keychain.totalCalls, keychainOpsBeforeStaged)

    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    let persistedBeforeCommit = fixture.requests.last?.value(forHTTPHeaderField: "Cookie") ?? ""
    XCTAssertTrue(persistedBeforeCommit.contains("synthetic-owner-a"))
    XCTAssertFalse(persistedBeforeCommit.contains("synthetic-owner-b"))

    try await fixture.commitStaged(engine, handle, attemptId)
    _ = try await fixture.send(engine, handle, "/get-session")
    let persistedAfterCommit = fixture.requests.last?.value(forHTTPHeaderField: "Cookie") ?? ""
    XCTAssertEqual(persistedAfterCommit, "__Secure-better-auth.session_token=synthetic-owner-b")

    do {
      try await fixture.commitStaged(engine, handle, attemptId)
      XCTFail("Committing a retired attempt must fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }
    do {
      _ = try await fixture.sendStaged(engine, handle, attemptId, "/get-session")
      XCTFail("Sending on a retired attempt must fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }
  }

  func testConcurrentStagedAttemptsAreIsolatedAndDiscardDropsOnlyTargetAttempt() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let handle = "synthetic-concurrent-\(UUID().uuidString)"
    addTeardownBlock { await engine.invalidate() }

    let attempt1 = try await fixture.beginStaged(engine, handle)
    let attempt2 = try await fixture.beginStaged(engine, handle)
    XCTAssertNotEqual(attempt1, attempt2)

    fixture.cookie = "__Secure-better-auth.session_token=synthetic-a1; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, attempt1, "/sign-in/email")
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-a2; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, attempt2, "/sign-in/email")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))

    fixture.cookie = nil
    _ = try await fixture.sendStaged(engine, handle, attempt1, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-a1"
    )
    _ = try await fixture.sendStaged(engine, handle, attempt2, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-a2"
    )
    XCTAssertEqual(keychain.totalCalls, 0)

    await fixture.discardStaged(engine, handle, attempt1)
    XCTAssertEqual(keychain.totalCalls, 0)
    do {
      try await fixture.commitStaged(engine, handle, attempt1)
      XCTFail("Discarded attempt must not commit")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    _ = try await fixture.sendStaged(engine, handle, attempt2, "/convex/token")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-a2"
    )
    try await fixture.commitStaged(engine, handle, attempt2)
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-a2"
    )
  }

  func testStagedRequestsPreserveRedirectOversizedAndSecureHttpOnlyRules() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let handle = "synthetic-staged-rules-\(UUID().uuidString)"
    addTeardownBlock { await engine.invalidate() }
    let attemptId = try await fixture.beginStaged(engine, handle)

    fixture.status = 302
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-redirect; Path=/; HttpOnly; Secure"
    let redirected = try await fixture.sendStaged(engine, handle, attemptId, "/sign-in/email")
    XCTAssertEqual(redirected.status, 302)

    fixture.status = 200
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-overflow; Path=/; HttpOnly; Secure"
    fixture.body = Data(repeating: 65, count: AuthTransportEngine.maxBytes + 1)
    do {
      _ = try await fixture.sendStaged(engine, handle, attemptId, "/sign-in/email")
      XCTFail("Oversized staged response must fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .responseTooLarge)
    }

    fixture.body = Data("{}".utf8)
    fixture.cookie = "better-auth.session_token=synthetic-insecure; Path=/; HttpOnly"
    _ = try await fixture.sendStaged(engine, handle, attemptId, "/sign-in/email")
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-script; Path=/; Secure"
    _ = try await fixture.sendStaged(engine, handle, attemptId, "/sign-in/email")

    fixture.cookie = nil
    _ = try await fixture.sendStaged(engine, handle, attemptId, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "better-auth.session_token=synthetic-insecure"
    )
    XCTAssertEqual(keychain.totalCalls, 0)
  }

  func testStagedDiscardCancelClearAndFailedCommitFenceCallbacks() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let handle = "synthetic-staged-fence-\(UUID().uuidString)"
    addTeardownBlock { await engine.invalidate() }

    let discardAttempt = try await fixture.beginStaged(engine, handle)
    let startedDiscard = expectation(description: "Staged request started for discard fence")
    fixture.hold = { startedDiscard.fulfill() }
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-stale-discard; Path=/; HttpOnly; Secure"
    let discardedOp = Task {
      try await engine.sendStaged(
        requestId: "staged-held-discard", attemptId: discardAttempt,
        serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        url: fixture.origin + "/api/auth/sign-in/email", method: "POST", body: "{}"
      )
    }
    await fulfillment(of: [startedDiscard], timeout: 5)
    await fixture.discardStaged(engine, handle, discardAttempt)
    switch await discardedOp.result {
    case .success: XCTFail("Discarded staged request must not complete")
    case .failure(let error): XCTAssertEqual(error as? AuthTransportFailure, .cancelled)
    }
    fixture.release()
    fixture.hold = nil
    XCTAssertEqual(keychain.totalCalls, 0)
    do {
      try await fixture.commitStaged(engine, handle, discardAttempt)
      XCTFail("Discarded attempt must reject commit")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    let cancelAttempt = try await fixture.beginStaged(engine, handle)
    fixture.cookie = "__Secure-better-auth.two_factor=synthetic-kept; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, cancelAttempt, "/sign-in/email")
    let startedCancel = expectation(description: "Staged request started for request cancel")
    fixture.hold = { startedCancel.fulfill() }
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-cancelled; Path=/; HttpOnly; Secure"
    let cancelledOp = Task {
      try await engine.sendStaged(
        requestId: "staged-held-cancel", attemptId: cancelAttempt,
        serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        url: fixture.origin + "/api/auth/two-factor/verify-totp", method: "POST", body: "{}"
      )
    }
    await fulfillment(of: [startedCancel], timeout: 5)
    await engine.cancel(requestId: "staged-held-cancel")
    switch await cancelledOp.result {
    case .success: XCTFail("Cancelled staged request must not complete")
    case .failure(let error): XCTAssertEqual(error as? AuthTransportFailure, .cancelled)
    }
    fixture.release()
    fixture.hold = nil
    fixture.cookie = nil
    _ = try await fixture.sendStaged(engine, handle, cancelAttempt, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.two_factor=synthetic-kept"
    )

    fixture.cookie = "__Secure-better-auth.session_token=synthetic-owner-a; Path=/; HttpOnly; Secure"
    _ = try await fixture.send(engine, handle, "/sign-in/email")
    let failCommitAttempt = try await fixture.beginStaged(engine, handle)
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-owner-b; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, failCommitAttempt, "/sign-in/email")
    keychain.updateStatus = errSecInteractionNotAllowed
    do {
      try await fixture.commitStaged(engine, handle, failCommitAttempt)
      XCTFail("Commit must fail when Keychain write fails")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .storage)
    }
    keychain.updateStatus = nil
    do {
      try await fixture.commitStaged(engine, handle, failCommitAttempt)
      XCTFail("Failed commit must discard its staged attempt")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }
    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-owner-a"
    )

    let clearAttempt = try await fixture.beginStaged(engine, handle)
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-clear-staged; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, clearAttempt, "/sign-in/email")
    keychain.deleteStatus = errSecIO
    try await fixture.clear(engine, handle)
    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertNil(fixture.requests.last?.value(forHTTPHeaderField: "Cookie"))
    do {
      try await fixture.commitStaged(engine, handle, clearAttempt)
      XCTFail("clearCredentials must discard staged attempts")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    let clearFailAttempt = try await fixture.beginStaged(engine, handle)
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-stuck; Path=/; HttpOnly; Secure"
    _ = try await fixture.send(engine, handle, "/sign-in/email")
    _ = try await fixture.sendStaged(engine, handle, clearFailAttempt, "/sign-in/email")
    keychain.updateStatus = errSecInteractionNotAllowed
    do {
      try await fixture.clear(engine, handle)
      XCTFail("clearCredentials must fail when both Keychain delete and update fail")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .storage)
    }
    do {
      try await fixture.commitStaged(engine, handle, clearFailAttempt)
      XCTFail("clearCredentials must still discard staged attempts when Keychain clear fails")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }
  }

  func testDiscardWaitsForCommittingStoreAndDoesNotMisreportAnAppliedWrite() async throws {
    for writeBeforeGate in [false, true] {
      let fixture = AuthFixture()
      defer { fixture.remove() }
      let keychain = MockPrivateSessionKeychainClient()
      let origin = URL(string: fixture.origin)!
      let underlying = try PrivateSessionCookieStore(
        serverOrigin: origin, sessionHandle: "synthetic-gated", authOrigin: origin,
        keychain: keychain
      )
      let entered = expectation(description: "Replacement reached store gate")
      let cancelled = expectation(description: "Discard cancelled retained commit")
      let store = GatedAuthCookieStore(
        underlying: underlying, writeBeforeGate: writeBeforeGate,
        entered: entered, cancelled: cancelled
      )
      let engine = AuthTransportEngine(
        protocolClasses: [AuthFixtureProtocol.self], keychain: keychain,
        cookieStoreFactory: { _, _ in store }
      )
      let module = LyridAuthTransport(engine: engine)
      let attemptId = try await fixture.beginStaged(engine, "synthetic-gated")
      fixture.cookie = "__Secure-better-auth.session_token=synthetic-new; Path=/; HttpOnly; Secure"
      _ = try await fixture.sendStaged(engine, "synthetic-gated", attemptId, "/sign-in/email")
      let commit = Task {
        await bridgeOutcome(module) { resolve, reject in
          module.commitStagedCredentials(
            attemptId, serverOrigin: fixture.origin, sessionHandle: "synthetic-gated",
            authBase: fixture.origin + "/api/auth", resolve: resolve, reject: reject
          )
        }
      }
      await fulfillment(of: [entered], timeout: 2)
      let returned = expectation(description: "Discard must not acknowledge a suspended replacement")
      returned.isInverted = true
      let discard = Task {
        let outcome = await bridgeOutcome(module) { resolve, reject in
          module.discardStagedCredentials(
            attemptId, serverOrigin: fixture.origin, sessionHandle: "synthetic-gated",
            authBase: fixture.origin + "/api/auth", resolve: resolve, reject: reject
          )
        }
        returned.fulfill()
        return outcome
      }
      await fulfillment(of: [cancelled], timeout: 2)
      await fulfillment(of: [returned], timeout: 0.05)
      await store.release()
      let discarded = await discard.value
      XCTAssertNil(discarded.errorCode)
      let committed = await commit.value
      XCTAssertEqual(committed.errorCode, writeBeforeGate ? nil : "cancelled")
      let saved = try await underlying.cookies(
        for: URL(string: fixture.origin + "/api/auth/get-session")!, now: Date()
      )
      XCTAssertEqual(saved.map(\.value), writeBeforeGate ? ["synthetic-new"] : [])
      await engine.invalidate()
    }
  }

  func testExplicitBeginRejectsUnknownAttemptsEnforcesBoundsAndPreventsReuseAfterMoreThan64Cycles() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let handle = "synthetic-explicit-\(UUID().uuidString)"
    let otherHandle = "synthetic-other-\(UUID().uuidString)"
    addTeardownBlock { await engine.invalidate() }

    for unknown in [UUID().uuidString, "caller-fabricated"] {
      do {
        _ = try await fixture.sendStaged(engine, handle, unknown, "/sign-in/email")
        XCTFail("Unknown attempt must not allocate on send")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
      do {
        try await fixture.commitStaged(engine, handle, unknown)
        XCTFail("Unknown attempt must not commit")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    }
    XCTAssertTrue(fixture.requests.isEmpty)
    XCTAssertEqual(keychain.totalCalls, 0)

    var active: [String] = []
    for _ in 0..<8 {
      let id = try await fixture.beginStaged(engine, handle)
      XCTAssertNotNil(UUID(uuidString: id))
      active.append(id)
    }
    XCTAssertEqual(Set(active).count, 8)
    do {
      _ = try await fixture.beginStaged(engine, handle)
      XCTFail("Active staged attempts must stay bounded at 8")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    do {
      _ = try await fixture.sendStaged(engine, otherHandle, active[0], "/get-session")
      XCTFail("Attempt ID must stay scoped to its originating container")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    let discardedId = active[0]
    let committedId = active[1]
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-committed; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, committedId, "/sign-in/email")
    try await fixture.commitStaged(engine, handle, committedId)
    for id in active where id != committedId {
      await fixture.discardStaged(engine, handle, id)
    }

    fixture.cookie = nil
    for _ in 0..<70 {
      let cycleId = try await fixture.beginStaged(engine, handle)
      _ = try await fixture.sendStaged(engine, handle, cycleId, "/get-session")
      await fixture.discardStaged(engine, handle, cycleId)
    }

    for retired in [discardedId, committedId] {
      do {
        _ = try await fixture.sendStaged(engine, handle, retired, "/sign-in/email")
        XCTFail("Retired attempt must never be recreated even after >64 cycles")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
      do {
        try await fixture.commitStaged(engine, handle, retired)
        XCTFail("Retired attempt must never commit even after >64 cycles")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    }
  }

  func testAbsentAndMismatchedDiscardScopesDoNotRetireFutureAttempts() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    for index in 0..<128 {
      await fixture.discardStaged(engine, "absent-\(index)", UUID().uuidString)
    }
    let attemptId = try await fixture.beginStaged(engine, "absent-0")
    await engine.discardStagedCredentials(
      attemptId: attemptId, serverOrigin: fixture.origin, sessionHandle: "absent-0",
      authBase: fixture.origin + "/wrong-auth"
    )
    _ = try await fixture.sendStaged(engine, "absent-0", attemptId, "/get-session")
    XCTAssertEqual(keychain.totalCalls, 0)
    await engine.invalidate()
  }

  func testStagedIdentifierBoundsRejectBeforeOpeningStorageOrNetwork() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let oversized = String(repeating: "é", count: 129)
    for handle in [oversized, "handle\nalias", ""] {
      do {
        _ = try await engine.beginStagedAttempt(
          serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth"
        )
        XCTFail("Oversized or ambiguous handle must be refused on begin")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    }
    for (requestId, attemptId, handle) in [
      (oversized, "attempt", "handle"), ("request", oversized, "handle"),
      ("request", "attempt", oversized), ("request", "attempt", "handle\nalias"),
    ] {
      do {
        _ = try await engine.sendStaged(
          requestId: requestId, attemptId: attemptId, serverOrigin: fixture.origin,
          sessionHandle: handle, authBase: fixture.origin + "/api/auth",
          url: fixture.origin + "/api/auth/get-session", method: "GET", body: nil
        )
        XCTFail("Oversized or ambiguous staged identifiers must be refused")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    }
    XCTAssertTrue(fixture.requests.isEmpty)
    XCTAssertEqual(keychain.totalCalls, 0)
    await engine.invalidate()
  }

  func testBridgeStagedLifecycleAndSecretFreeDiagnostics() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let module = LyridAuthTransport(engine: engine)
    defer { module.invalidate() }
    let handle = "synthetic-bridge-\(UUID().uuidString)"
    let secret = "synthetic-secret-cookie-value"

    let beginReply = await bridgeOutcome(module) { resolve, reject in
      module.beginStagedAttempt(
        fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertNil(beginReply.errorCode)
    let attemptId = try XCTUnwrap(beginReply.stringValue)
    XCTAssertNotNil(UUID(uuidString: attemptId))

    let unknownReply = await bridgeOutcome(module) { resolve, reject in
      module.sendStagedRequest(
        "bridge-unknown-req", attemptId: "unallocated-attempt",
        serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        url: fixture.origin + "/api/auth/sign-in/email",
        method: "POST", body: "{}",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(unknownReply.errorCode, "invalid_request")
    XCTAssertFalse(unknownReply.errorMessage?.contains("unallocated-attempt") == true)

    fixture.cookie = "__Secure-better-auth.session_token=\(secret); Path=/; HttpOnly; Secure"
    let stagedReply = await bridgeOutcome(module) { resolve, reject in
      module.sendStagedRequest(
        "bridge-req-1", attemptId: attemptId,
        serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        url: fixture.origin + "/api/auth/sign-in/email",
        method: "POST", body: "{}",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertNil(stagedReply.errorCode)
    XCTAssertEqual(stagedReply.version, 1)
    XCTAssertEqual(stagedReply.status, 200)
    XCTAssertNil(stagedReply.headers?["set-cookie"])
    XCTAssertEqual(keychain.totalCalls, 0)

    keychain.updateStatus = errSecInteractionNotAllowed
    keychain.addStatus = errSecInteractionNotAllowed
    let commitFailure = await bridgeOutcome(module) { resolve, reject in
      module.commitStagedCredentials(
        attemptId, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(commitFailure.errorCode, "storage")
    XCTAssertFalse(commitFailure.errorMessage?.contains(secret) == true)
    XCTAssertFalse(commitFailure.errorMessage?.contains(attemptId) == true)
    XCTAssertFalse(commitFailure.errorMessage?.contains(handle) == true)
    XCTAssertFalse(commitFailure.errorMessage?.contains(fixture.origin) == true)

    let retiredFailure = await bridgeOutcome(module) { resolve, reject in
      module.commitStagedCredentials(
        attemptId, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(retiredFailure.errorCode, "invalid_request")
    XCTAssertFalse(retiredFailure.errorMessage?.contains(attemptId) == true)

    let discardReply = await bridgeOutcome(module) { resolve, reject in
      module.discardStagedCredentials(
        nil, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertNil(discardReply.errorCode)

    keychain.deleteStatus = errSecIO
    let clearFailure = await bridgeOutcome(module) { resolve, reject in
      module.clearCredentials(
        fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(clearFailure.errorCode, "storage")
    XCTAssertFalse(clearFailure.errorMessage?.contains(secret) == true)
    XCTAssertFalse(clearFailure.errorMessage?.contains(handle) == true)
  }

  func testInterruptedBeginAndScopeDisposalCleanUpWithoutLeakingSlots() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let engine = AuthTransportEngine(protocolClasses: [AuthFixtureProtocol.self], keychain: keychain)
    let module = LyridAuthTransport(engine: engine)
    let handle = "synthetic-begin-cancel-\(UUID().uuidString)"

    let preCancelled = Task { () throws -> String in
      withUnsafeCurrentTask { $0?.cancel() }
      return try await fixture.beginStaged(engine, handle)
    }
    switch await preCancelled.result {
    case .success: XCTFail("Pre-cancelled begin must not allocate an attempt")
    case .failure(let error): XCTAssertEqual(error as? AuthTransportFailure, .cancelled)
    }

    let (beginOutcome, disposeOutcome) = await withCheckedContinuation {
      (continuation: CheckedContinuation<(BridgeOutcome, BridgeOutcome), Never>) in
      let lock = NSLock()
      var beginResult: BridgeOutcome?
      var disposeResult: BridgeOutcome?
      func finishIfReady() {
        if let beginResult, let disposeResult {
          continuation.resume(returning: (beginResult, disposeResult))
        }
      }
      module.methodQueue.async {
        module.beginStagedAttempt(
          fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth",
          resolve: { value in
            lock.lock()
            beginResult = BridgeOutcome(stringValue: value as? String)
            finishIfReady()
            lock.unlock()
          },
          reject: { code, message, _ in
            lock.lock()
            beginResult = BridgeOutcome(errorCode: code ?? "", errorMessage: message ?? "")
            finishIfReady()
            lock.unlock()
          }
        )
        module.discardStagedCredentials(
          nil, serverOrigin: fixture.origin, sessionHandle: handle,
          authBase: fixture.origin + "/api/auth",
          resolve: { _ in
            lock.lock()
            disposeResult = BridgeOutcome()
            finishIfReady()
            lock.unlock()
          },
          reject: { code, message, _ in
            lock.lock()
            disposeResult = BridgeOutcome(errorCode: code ?? "", errorMessage: message ?? "")
            finishIfReady()
            lock.unlock()
          }
        )
      }
    }
    XCTAssertNil(disposeOutcome.errorCode)
    if let resolvedId = beginOutcome.stringValue {
      do {
        _ = try await fixture.sendStaged(engine, handle, resolvedId, "/get-session")
        XCTFail("Scope-disposed attempt returned from racing begin must be dead")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    } else {
      XCTAssertEqual(beginOutcome.errorCode, "cancelled")
      XCTAssertFalse(beginOutcome.errorMessage?.contains(handle) == true)
    }

    var allocated: [String] = []
    for _ in 0..<8 {
      allocated.append(try await fixture.beginStaged(engine, handle))
    }
    XCTAssertEqual(allocated.count, 8)
    await fixture.discardStaged(engine, handle, nil)
    for id in allocated {
      do {
        _ = try await fixture.sendStaged(engine, handle, id, "/get-session")
        XCTFail("Scope-wide discard must remove all attempts")
      } catch {
        XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
      }
    }

    module.invalidate()
    let afterInvalidate = await bridgeOutcome(module) { resolve, reject in
      module.beginStagedAttempt(
        fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(afterInvalidate.errorCode, "invalid_request")
    XCTAssertFalse(afterInvalidate.errorMessage?.contains(handle) == true)
  }

  func testInterruptedBeginAndDiscardedStagedContainerDoNotRetainEmptyScope() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let handle = "synthetic-prune-\(UUID().uuidString)"
    let probe = FactoryProbe(cancelFirst: true)
    let engine = AuthTransportEngine(
      protocolClasses: [AuthFixtureProtocol.self],
      keychain: keychain,
      cookieStoreFactory: { origin, sessionHandle in
        if probe.recordCall() { withUnsafeCurrentTask { $0?.cancel() } }
        return try PrivateSessionCookieStore(
          serverOrigin: origin, sessionHandle: sessionHandle, authOrigin: origin, keychain: keychain
        )
      }
    )
    addTeardownBlock { await engine.invalidate() }

    let interrupted = Task {
      try await engine.beginStagedAttempt(
        serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth"
      )
    }
    switch await interrupted.result {
    case .success:
      XCTFail("Interrupted begin after store creation must throw cancelled")
    case .failure(let error):
      XCTAssertEqual(error as? AuthTransportFailure, .cancelled)
    }

    let alternateAttempt = try await engine.beginStagedAttempt(
      serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/v2/auth"
    )
    await engine.discardStagedCredentials(
      attemptId: alternateAttempt, serverOrigin: fixture.origin, sessionHandle: handle,
      authBase: fixture.origin + "/v2/auth"
    )

    let reboundAttempt = try await engine.beginStagedAttempt(
      serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth"
    )
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-live; Path=/; HttpOnly; Secure"
    _ = try await fixture.sendStaged(engine, handle, reboundAttempt, "/sign-in/email")
    try await fixture.commitStaged(engine, handle, reboundAttempt)

    let extraAttempt = try await fixture.beginStaged(engine, handle)
    await fixture.discardStaged(engine, handle, extraAttempt)

    do {
      _ = try await engine.beginStagedAttempt(
        serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/v2/auth"
      )
      XCTFail("Committed live container must stay pinned to its authBase")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }

    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-live"
    )
  }

  func testGlobalStagedAttemptLimitAcrossHandlesAndPruningOnDiscard() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let probe = FactoryProbe(cancelFirst: false)
    let engine = AuthTransportEngine(
      protocolClasses: [AuthFixtureProtocol.self],
      keychain: keychain,
      cookieStoreFactory: { origin, sessionHandle in
        _ = probe.recordCall()
        return try PrivateSessionCookieStore(
          serverOrigin: origin, sessionHandle: sessionHandle, authOrigin: origin, keychain: keychain
        )
      }
    )
    addTeardownBlock { await engine.invalidate() }

    var active: [(handle: String, attemptId: String)] = []
    for index in 0..<32 {
      let handle = "synthetic-global-\(index)"
      let attemptId = try await fixture.beginStaged(engine, handle)
      active.append((handle, attemptId))
    }
    XCTAssertEqual(probe.calls, 32)

    do {
      _ = try await fixture.beginStaged(engine, "synthetic-global-overflow")
      XCTFail("Global active staged attempts across handles must be bounded")
    } catch {
      XCTAssertEqual(error as? AuthTransportFailure, .invalidRequest)
    }
    XCTAssertEqual(probe.calls, 32)

    for entry in active {
      await fixture.discardStaged(engine, entry.handle, entry.attemptId)
    }

    for index in 0..<64 {
      let handle = "synthetic-pruned-\(index)"
      let first = try await engine.beginStagedAttempt(
        serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth"
      )
      await engine.discardStagedCredentials(
        attemptId: first, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/api/auth"
      )
      let second = try await engine.beginStagedAttempt(
        serverOrigin: fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/v2/auth"
      )
      await engine.discardStagedCredentials(
        attemptId: second, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/v2/auth"
      )
    }
    XCTAssertEqual(keychain.totalCalls, 0)
  }

  private final class FactoryProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelFirst: Bool
    private var count = 0

    init(cancelFirst: Bool) { self.cancelFirst = cancelFirst }

    var calls: Int {
      lock.lock()
      defer { lock.unlock() }
      return count
    }

    func recordCall() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      count += 1
      let shouldCancel = cancelFirst
      cancelFirst = false
      return shouldCancel
    }
  }

  func testBridgeStaleAuthBaseDoesNotCancelActiveStagedRequestOrCommit() async throws {
    let fixture = AuthFixture()
    defer { fixture.remove() }
    let keychain = MockPrivateSessionKeychainClient()
    let origin = URL(string: fixture.origin)!
    let handle = "synthetic-stale-base-\(UUID().uuidString)"
    let underlying = try PrivateSessionCookieStore(
      serverOrigin: origin, sessionHandle: handle, authOrigin: origin, keychain: keychain
    )
    let commitEntered = expectation(description: "Gated commit entered cookie store")
    let commitCancelled = expectation(description: "Gated commit must not be cancelled by stale authBase")
    commitCancelled.isInverted = true
    let gated = GatedAuthCookieStore(
      underlying: underlying, writeBeforeGate: true,
      entered: commitEntered, cancelled: commitCancelled
    )
    let engine = AuthTransportEngine(
      protocolClasses: [AuthFixtureProtocol.self], keychain: keychain,
      cookieStoreFactory: { _, _ in gated }
    )
    let module = LyridAuthTransport(engine: engine)
    defer { module.invalidate() }

    let beginReply = await bridgeOutcome(module) { resolve, reject in
      module.beginStagedAttempt(
        fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/api/auth",
        resolve: resolve, reject: reject
      )
    }
    let attemptId = try XCTUnwrap(beginReply.stringValue)

    let requestStarted = expectation(description: "Staged bridge request started")
    fixture.hold = { requestStarted.fulfill() }
    fixture.cookie = "__Secure-better-auth.session_token=synthetic-live; Path=/; HttpOnly; Secure"
    let stagedTask = Task {
      await self.bridgeOutcome(module) { resolve, reject in
        module.sendStagedRequest(
          "stale-base-req", attemptId: attemptId,
          serverOrigin: fixture.origin, sessionHandle: handle,
          authBase: fixture.origin + "/api/auth",
          url: fixture.origin + "/api/auth/sign-in/email",
          method: "POST", body: "{}",
          resolve: resolve, reject: reject
        )
      }
    }
    await fulfillment(of: [requestStarted], timeout: 5)

    let staleDiscard = await bridgeOutcome(module) { resolve, reject in
      module.discardStagedCredentials(
        attemptId, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/wrong-auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertNil(staleDiscard.errorCode)
    let staleClear = await bridgeOutcome(module) { resolve, reject in
      module.clearCredentials(
        fixture.origin, sessionHandle: handle, authBase: fixture.origin + "/wrong-auth",
        resolve: resolve, reject: reject
      )
    }
    XCTAssertEqual(staleClear.errorCode, "storage")

    fixture.release()
    fixture.hold = nil
    let stagedReply = await stagedTask.value
    XCTAssertNil(stagedReply.errorCode)
    XCTAssertEqual(stagedReply.status, 200)

    let commitTask = Task {
      await self.bridgeOutcome(module) { resolve, reject in
        module.commitStagedCredentials(
          attemptId, serverOrigin: fixture.origin, sessionHandle: handle,
          authBase: fixture.origin + "/api/auth",
          resolve: resolve, reject: reject
        )
      }
    }
    await fulfillment(of: [commitEntered], timeout: 5)

    _ = await bridgeOutcome(module) { resolve, reject in
      module.discardStagedCredentials(
        attemptId, serverOrigin: fixture.origin, sessionHandle: handle,
        authBase: fixture.origin + "/wrong-auth",
        resolve: resolve, reject: reject
      )
    }
    await fulfillment(of: [commitCancelled], timeout: 0.1)

    await gated.release()
    let commitReply = await commitTask.value
    XCTAssertNil(commitReply.errorCode)
    fixture.cookie = nil
    _ = try await fixture.send(engine, handle, "/get-session")
    XCTAssertEqual(
      fixture.requests.last?.value(forHTTPHeaderField: "Cookie"),
      "__Secure-better-auth.session_token=synthetic-live"
    )
  }

  private struct BridgeOutcome: Sendable {
    var stringValue: String? = nil
    var version: Int? = nil
    var status: Int? = nil
    var headers: [String: String]? = nil
    var errorCode: String? = nil
    var errorMessage: String? = nil
  }

  private func bridgeOutcome(
    _ module: LyridAuthTransport,
    _ invoke: @escaping (@escaping RCTPromiseResolveBlock, @escaping RCTPromiseRejectBlock) -> Void
  ) async -> BridgeOutcome {
    await withCheckedContinuation { continuation in
      module.methodQueue.async {
        invoke(
          { value in
            let dict = value as? [String: Any]
            continuation.resume(returning: BridgeOutcome(
              stringValue: value as? String,
              version: dict?["version"] as? Int,
              status: dict?["status"] as? Int,
              headers: dict?["headers"] as? [String: String]
            ))
          },
          { code, message, _ in
            continuation.resume(returning: BridgeOutcome(
              errorCode: code ?? "", errorMessage: message ?? ""
            ))
          }
        )
      }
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

  func beginStaged(_ engine: AuthTransportEngine, _ handle: String) async throws -> String {
    try await engine.beginStagedAttempt(
      serverOrigin: origin, sessionHandle: handle, authBase: origin + "/api/auth"
    )
  }

  func sendStaged(
    _ engine: AuthTransportEngine, _ handle: String, _ attemptId: String, _ path: String
  ) async throws -> PrivateAuthResponse {
    let read = path == "/get-session" || path == "/convex/token"
    return try await engine.sendStaged(
      requestId: UUID().uuidString, attemptId: attemptId, serverOrigin: origin,
      sessionHandle: handle, authBase: origin + "/api/auth",
      url: origin + "/api/auth" + path, method: read ? "GET" : "POST", body: read ? nil : "{}"
    )
  }

  func commitStaged(
    _ engine: AuthTransportEngine, _ handle: String, _ attemptId: String
  ) async throws {
    try await engine.commitStagedCredentials(
      attemptId: attemptId, serverOrigin: origin, sessionHandle: handle,
      authBase: origin + "/api/auth"
    )
  }

  func discardStaged(
    _ engine: AuthTransportEngine, _ handle: String, _ attemptId: String?
  ) async {
    await engine.discardStagedCredentials(
      attemptId: attemptId, serverOrigin: origin, sessionHandle: handle,
      authBase: origin + "/api/auth"
    )
  }
}

private actor GatedAuthCookieStore: PrivateSessionCookieStorage {
  let underlying: PrivateSessionCookieStore
  let writeBeforeGate: Bool
  let entered: XCTestExpectation
  let cancelled: XCTestExpectation
  private var gate: CheckedContinuation<Void, Never>?

  init(
    underlying: PrivateSessionCookieStore, writeBeforeGate: Bool,
    entered: XCTestExpectation, cancelled: XCTestExpectation
  ) {
    self.underlying = underlying
    self.writeBeforeGate = writeBeforeGate
    self.entered = entered
    self.cancelled = cancelled
  }

  func receive(_ cookies: [HTTPCookie], from responseURL: URL, now: Date) async throws {
    try await underlying.receive(cookies, from: responseURL, now: now)
  }

  func cookies(for requestURL: URL, now: Date) async throws -> [HTTPCookie] {
    try await underlying.cookies(for: requestURL, now: now)
  }

  func replace(with staged: StagedCookieJar, now: Date) async throws {
    if writeBeforeGate { try await underlying.replace(with: staged, now: now) }
    let cancelled = cancelled
    await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        gate = continuation
        entered.fulfill()
      }
    } onCancel: {
      cancelled.fulfill()
    }
    if !writeBeforeGate { try await underlying.replace(with: staged, now: now) }
  }

  func clear() async throws { try await underlying.clear() }

  func release() {
    gate?.resume()
    gate = nil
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
