import Foundation
import XCTest
import LyridEffect

final class PrivateSessionCookieStoreTests: XCTestCase {
  private let server = URL(string: "https://reader-a.example.test")!
  private let backend = URL(string: "https://auth.example.test")!
  private let request = URL(string: "https://auth.example.test/api/auth/get-session")!

  private func store(
    _ handle: String,
    server: URL? = nil,
    backend: URL? = nil
  ) throws -> PrivateSessionCookieStore {
    try PrivateSessionCookieStore(
      serverOrigin: server ?? self.server, sessionHandle: handle,
      authOrigin: backend ?? self.backend)
  }

  private func cookie(
    name: String = "__Secure-better-auth.session_token",
    value: String = "synthetic-session",
    domain: String = "auth.example.test",
    path: String = "/",
    secure: Bool = true,
    httpOnly: Bool = true,
    expires: Date? = nil
  ) throws -> HTTPCookie {
    var properties: [HTTPCookiePropertyKey: Any] = [
      .name: name, .value: value, .domain: domain, .path: path,
    ]
    if secure { properties[.secure] = "TRUE" }
    if httpOnly { properties[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
    if let expires { properties[.expires] = expires }
    return try XCTUnwrap(HTTPCookie(properties: properties))
  }

  private func responseCookies(_ headers: [String]) -> [HTTPCookie] {
    headers.flatMap { header in
      let cookies = HTTPCookie.cookies(
        withResponseHeaderFields: ["Set-Cookie": header], for: request)
      XCTAssertEqual(cookies.count, 1)
      return cookies
    }
  }

  func testBetterAuthSecureSessionAndTwoFactorWireCookies() async throws {
    let jar = try store(UUID().uuidString)
    do {
      let session = responseCookies([
        "__Secure-better-auth.session_token=synthetic-session; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
      ])
      try await jar.receive(session, from: request, now: Date())
      let signedIn = try await jar.cookies(for: request, now: Date())
      XCTAssertEqual(signedIn.map(\.name), ["__Secure-better-auth.session_token"])

      let challenge = responseCookies([
        "__Secure-better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax",
        "__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax",
        "__Secure-better-auth.two_factor=synthetic-challenge; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax",
      ])
      try await jar.receive(challenge, from: request, now: Date())
      let awaitingCode = try await jar.cookies(for: request, now: Date())
      XCTAssertEqual(awaitingCode.map(\.name), ["__Secure-better-auth.two_factor"])
      XCTAssertTrue(awaitingCode.first?.isSecure == true)
      XCTAssertTrue(awaitingCode.first?.isHTTPOnly == true)

      let exhausted = responseCookies([
        "__Secure-better-auth.two_factor=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"
      ])
      try await jar.receive(exhausted, from: request, now: Date())
      let cleared = try await jar.cookies(for: request, now: Date())
      XCTAssertTrue(cleared.isEmpty)
    } catch {
      try? await jar.clear()
      throw error
    }
    try await jar.clear()
  }

  func testBetterAuthNonSecureWireConfigurationIsNotAdmitted() async throws {
    let jar = try store(UUID().uuidString)
    do {
      let unsupported = responseCookies([
        "better-auth.session_token=synthetic-session; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax",
        "better-auth.two_factor=synthetic-challenge; Max-Age=600; Path=/; HttpOnly; SameSite=Lax",
      ])
      XCTAssertTrue(unsupported.allSatisfy { !$0.isSecure && $0.isHTTPOnly })
      try await jar.receive(unsupported, from: request, now: Date())
      let selected = try await jar.cookies(for: request, now: Date())
      XCTAssertTrue(selected.isEmpty)
    } catch {
      try? await jar.clear()
      throw error
    }
    try await jar.clear()
  }

  func testPersistenceAndExactSignOutIsolation() async throws {
    let handle = UUID().uuidString
    let first = try store(handle)
    let otherServer = try store(
      handle, server: URL(string: "https://reader-b.example.test")!)
    let otherContainer = try store(handle + "-other")
    let now = Date()
    do {
      try await first.receive([cookie()], from: request, now: now)
      try await otherServer.receive(
        [cookie(value: "synthetic-other-server")], from: request, now: now)
      try await otherContainer.receive(
        [cookie(value: "synthetic-other-container")], from: request, now: now)
      let reopened = try store(handle)
      let restored = try await reopened.cookies(for: request, now: now)
      XCTAssertEqual(restored.count, 1)
      XCTAssertTrue(restored.first?.value == "synthetic-session")
      XCTAssertTrue(restored.first?.isSecure == true)
      XCTAssertTrue(restored.first?.isHTTPOnly == true)

      try await reopened.clear()
      try await reopened.clear()
      let cleared = try await first.cookies(for: request, now: now)
      let serverCookies = try await otherServer.cookies(for: request, now: now)
      let containerCookies = try await otherContainer.cookies(for: request, now: now)
      XCTAssertTrue(cleared.isEmpty)
      XCTAssertTrue(serverCookies.first?.value == "synthetic-other-server")
      XCTAssertTrue(containerCookies.first?.value == "synthetic-other-container")
    } catch {
      try? await first.clear()
      try? await otherServer.clear()
      try? await otherContainer.clear()
      throw error
    }
    try await first.clear()
    try await otherServer.clear()
    try await otherContainer.clear()
  }

  func testSecureSelectionPathAndExpiry() async throws {
    let jar = try store(UUID().uuidString)
    let now = Date()
    do {
      try await jar.receive([
        cookie(expires: now.addingTimeInterval(60)),
        cookie(name: "auth-path", path: "/api/auth"),
        cookie(name: "wrong-domain", domain: "evil.example.test"),
        cookie(name: "insecure", secure: false),
        cookie(name: "script-readable", httpOnly: false),
        cookie(name: "expired", expires: now.addingTimeInterval(-1)),
      ], from: request, now: now)
      let selected = try await jar.cookies(for: request, now: now)
      XCTAssertEqual(selected.map(\.name), ["auth-path", "__Secure-better-auth.session_token"])
      let sibling = try await jar.cookies(
        for: URL(string: "https://auth.example.test/api/author")!, now: now)
      XCTAssertEqual(sibling.map(\.name), ["__Secure-better-auth.session_token"])
      let encodedPath = try await jar.cookies(
        for: URL(string: "https://auth.example.test/api%2Fauth/get-session")!, now: now)
      XCTAssertEqual(encodedPath.map(\.name), ["__Secure-better-auth.session_token"])
      let expired = try await jar.cookies(for: request, now: now.addingTimeInterval(61))
      XCTAssertEqual(expired.map(\.name), ["auth-path"])
      try await jar.receive(
        [cookie(name: "auth-path", path: "/api/auth", expires: now.addingTimeInterval(-1))],
        from: request, now: now.addingTimeInterval(61))
      let deleted = try await jar.cookies(for: request, now: now.addingTimeInterval(61))
      XCTAssertTrue(deleted.isEmpty)
    } catch {
      try? await jar.clear()
      throw error
    }
    try await jar.clear()
  }

  func testResponseCookiesReplaceWithoutDuplicatingDomainAliases() async throws {
    let jar = try store(UUID().uuidString)
    let now = Date()
    do {
      try await jar.receive([cookie()], from: request, now: now)
      let response = HTTPCookie.cookies(
        withResponseHeaderFields: [
          "Set-Cookie":
            "__Secure-better-auth.session_token=synthetic-rotated; Domain=.auth.example.test; Path=/; Secure; HttpOnly"
        ], for: request)
      XCTAssertEqual(response.count, 1)
      try await jar.receive(response, from: request, now: now)
      let rotated = try await jar.cookies(for: request, now: now)
      XCTAssertEqual(rotated.count, 1)
      XCTAssertTrue(rotated.first?.value == "synthetic-rotated")
    } catch {
      try? await jar.clear()
      throw error
    }
    try await jar.clear()
  }

  func testRefusesOtherOriginsAndBackendRebinding() async throws {
    let handle = UUID().uuidString
    let jar = try store(handle)
    let now = Date()
    do {
      try await jar.receive([cookie()], from: request, now: now)
      for url in [
        "http://auth.example.test/api/auth",
        "https://other.example.test/api/auth",
        "https://auth.example.test:444/api/auth",
        "https://user@auth.example.test/api/auth",
      ] {
        let destination = try XCTUnwrap(URL(string: url))
        do {
          _ = try await jar.cookies(for: destination, now: now)
          XCTFail("Accepted an unbound origin")
        } catch PrivateSessionCookieStore.StorageError.originRefused {}
        do {
          try await jar.receive([cookie()], from: destination, now: now)
          XCTFail("Accepted an unbound response")
        } catch PrivateSessionCookieStore.StorageError.originRefused {}
      }
      let rebound = try store(handle, backend: URL(string: "https://other.example.test")!)
      do {
        _ = try await rebound.cookies(
          for: URL(string: "https://other.example.test/api/auth")!, now: now)
        XCTFail("Accepted a different backend for persisted credentials")
      } catch PrivateSessionCookieStore.StorageError.corrupt {}
      let retained = try await jar.cookies(for: request, now: now)
      XCTAssertEqual(retained.count, 1)
    } catch {
      try? await jar.clear()
      throw error
    }
    try await jar.clear()
  }

  func testRestartAcrossProcesses() async throws {
    let environment = ProcessInfo.processInfo.environment
    guard let phase = environment["LYRID_COOKIE_RESTART_PHASE"],
      let handle = environment["LYRID_COOKIE_RESTART_HANDLE"]
    else { throw XCTSkip("Run with a seed phase and a restore phase in separate test processes") }
    let jar = try store(handle)
    let now = Date()
    if phase == "seed" {
      try await jar.clear()
      try await jar.receive(
        [cookie(value: "synthetic-process-\(ProcessInfo.processInfo.processIdentifier)")],
        from: request, now: now)
    } else {
      do {
        let restored = try await jar.cookies(for: request, now: now)
        XCTAssertEqual(restored.count, 1)
        XCTAssertTrue(restored.first?.value.hasPrefix("synthetic-process-") == true)
        XCTAssertFalse(
          restored.first?.value == "synthetic-process-\(ProcessInfo.processInfo.processIdentifier)")
      } catch {
        try? await jar.clear()
        throw error
      }
      try await jar.clear()
    }
  }
}
