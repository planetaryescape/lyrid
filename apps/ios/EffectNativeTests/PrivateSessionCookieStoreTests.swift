import Foundation
import Security
import XCTest
import LyridEffect

final class PrivateSessionCookieStoreTests: XCTestCase {
  private let server = URL(string: "https://reader-a.example.test")!
  private let backend = URL(string: "https://auth.example.test")!
  private let request = URL(string: "https://auth.example.test/api/auth/get-session")!

  private func store(
    _ handle: String,
    server: URL? = nil,
    backend: URL? = nil,
    keychain: any PrivateSessionKeychainClient = SecurityPrivateSessionKeychainClient()
  ) throws -> PrivateSessionCookieStore {
    try PrivateSessionCookieStore(
      serverOrigin: server ?? self.server, sessionHandle: handle,
      authOrigin: backend ?? self.backend, keychain: keychain)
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

  func testHttpOnlyCookiesWithoutSecureFromHttpsAreStoredAndSentAsSecure() async throws {
    let jar = try store(UUID().uuidString)
    do {
      let received = responseCookies([
        "better-auth.session_token=synthetic-session; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax",
        "better-auth.two_factor=synthetic-challenge; Max-Age=600; Path=/; HttpOnly; SameSite=Lax",
      ])
      XCTAssertTrue(received.allSatisfy { !$0.isSecure && $0.isHTTPOnly })
      try await jar.receive(received, from: request, now: Date())
      let selected = try await jar.cookies(for: request, now: Date())
      XCTAssertEqual(
        selected.map(\.name).sorted(), ["better-auth.session_token", "better-auth.two_factor"])
      XCTAssertTrue(selected.allSatisfy { $0.isSecure && $0.isHTTPOnly })
      var staged = try StagedCookieJar(authOrigin: backend)
      try staged.receive(received, from: request, now: Date())
      let stagedSelected = try staged.cookies(for: request, now: Date())
      XCTAssertEqual(stagedSelected.count, 2)
      XCTAssertTrue(stagedSelected.allSatisfy { $0.isSecure && $0.isHTTPOnly })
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

  func testStagedSequentialCookieCountOverflowLeavesWholeResponseUnapplied() throws {
    var jar = try StagedCookieJar(authOrigin: backend)
    let now = Date()
    for index in 0..<StagedCookieJar.maxCookies {
      try jar.receive([cookie(name: "cookie-\(index)")], from: request, now: now)
    }
    XCTAssertThrowsError(try jar.receive([
      cookie(name: "cookie-0", value: "must-not-replace"),
      cookie(name: "overflow"),
    ], from: request, now: now)) { error in
      XCTAssertEqual(error as? PrivateSessionCookieStore.StorageError, .limitExceeded)
    }
    let retained = try jar.cookies(for: request, now: now)
    XCTAssertEqual(retained.count, StagedCookieJar.maxCookies)
    XCTAssertEqual(retained.first { $0.name == "cookie-0" }?.value, "synthetic-session")
    try jar.receive([
      cookie(name: "cookie-0", expires: now.addingTimeInterval(-1)),
      cookie(name: "replacement"),
    ], from: request, now: now)
    XCTAssertEqual(try jar.cookies(for: request, now: now).count, StagedCookieJar.maxCookies)
  }

  func testStagedSequentialAggregateByteLimitIncludesNamesDomainsAndPaths() throws {
    var jar = try StagedCookieJar(authOrigin: backend)
    let now = Date()
    var bytes = 0
    for index in 0..<16 {
      let name = "cookie-\(index)"
      let value = String(repeating: "a", count: 4000)
      try jar.receive([cookie(name: name, value: value)], from: request, now: now)
      bytes += name.utf8.count + value.utf8.count + "auth.example.test".utf8.count + 1
    }
    let name = "last"
    let overhead = name.utf8.count + "auth.example.test".utf8.count + 1
    let value = String(repeating: "b", count: StagedCookieJar.maxBytes - bytes - overhead)
    try jar.receive([
      cookie(name: name, value: value)
    ], from: request, now: now)
    XCTAssertThrowsError(try jar.receive([
      cookie(name: name, value: value + "b")
    ], from: request, now: now)) { error in
      XCTAssertEqual(error as? PrivateSessionCookieStore.StorageError, .limitExceeded)
    }
    let retained = try jar.cookies(for: request, now: now)
    XCTAssertEqual(retained.count, 17)
    XCTAssertEqual(retained.first { $0.name == name }?.value, value)
  }

  func testStagedCookieJarEnforcesSecureHttpOnlyOriginPathAndExpiry() throws {
    XCTAssertThrowsError(try StagedCookieJar(authOrigin: URL(string: "http://auth.example.test")!)) { error in
      XCTAssertEqual(error as? PrivateSessionCookieStore.StorageError, .invalidScope)
    }

    var jar = try StagedCookieJar(authOrigin: backend)
    let now = Date()
    try jar.receive([
      cookie(expires: now.addingTimeInterval(60)),
      cookie(name: "auth-path", path: "/api/auth"),
      cookie(name: "wrong-domain", domain: "evil.example.test"),
      cookie(name: "script-readable", httpOnly: false),
      cookie(name: "expired", expires: now.addingTimeInterval(-1)),
    ], from: request, now: now)

    let selected = try jar.cookies(for: request, now: now)
    XCTAssertEqual(selected.map(\.name), ["auth-path", "__Secure-better-auth.session_token"])
    let sibling = try jar.cookies(
      for: URL(string: "https://auth.example.test/api/author")!, now: now)
    XCTAssertEqual(sibling.map(\.name), ["__Secure-better-auth.session_token"])

    let rotated = HTTPCookie.cookies(
      withResponseHeaderFields: [
        "Set-Cookie":
          "__Secure-better-auth.session_token=synthetic-rotated; Domain=.auth.example.test; Path=/; Secure; HttpOnly"
      ], for: request)
    try jar.receive(rotated, from: request, now: now)
    let afterRotate = try jar.cookies(for: request, now: now)
    XCTAssertEqual(afterRotate.count, 2)
    XCTAssertEqual(
      afterRotate.first { $0.name == "__Secure-better-auth.session_token" }?.value,
      "synthetic-rotated"
    )

    let wrongOrigin = URL(string: "https://other.example.test/api/auth/get-session")!
    XCTAssertThrowsError(try jar.cookies(for: wrongOrigin, now: now)) { error in
      XCTAssertEqual(error as? PrivateSessionCookieStore.StorageError, .originRefused)
    }
    XCTAssertThrowsError(try jar.receive([cookie()], from: wrongOrigin, now: now)) { error in
      XCTAssertEqual(error as? PrivateSessionCookieStore.StorageError, .originRefused)
    }
  }

  func testReplaceAtomicallyReplacesArchiveWithoutMergingStaleCookies() async throws {
    let mock = MockPrivateSessionKeychainClient()
    let jar = try store("synthetic-replace", keychain: mock)
    let now = Date()

    try await jar.receive([
      cookie(name: "__Secure-better-auth.session_token", value: "synthetic-owner-a"),
      cookie(name: "__Secure-better-auth.two_factor", value: "synthetic-stale-challenge"),
    ], from: request, now: now)
    let readsBeforeReplace = mock.copyCount

    var staged = try StagedCookieJar(authOrigin: backend)
    try staged.receive([
      cookie(name: "__Secure-better-auth.session_token", value: "synthetic-owner-b", expires: now.addingTimeInterval(60)),
      cookie(name: "__Secure-better-auth.short_lived", value: "synthetic-drop", expires: now.addingTimeInterval(10)),
    ], from: request, now: now)

    let commitTime = now.addingTimeInterval(20)
    try await jar.replace(with: staged, now: commitTime)
    XCTAssertEqual(mock.copyCount, readsBeforeReplace)
    let promoted = try await jar.cookies(for: request, now: commitTime)
    XCTAssertEqual(promoted.map(\.name), ["__Secure-better-auth.session_token"])
    XCTAssertEqual(promoted.first?.value, "synthetic-owner-b")

    let otherOriginJar = try StagedCookieJar(authOrigin: URL(string: "https://other.example.test")!)
    do {
      try await jar.replace(with: otherOriginJar, now: now)
      XCTFail("Accepted a staged jar for another origin")
    } catch PrivateSessionCookieStore.StorageError.originRefused {}

    let stillOwnerB = try await jar.cookies(for: request, now: now)
    XCTAssertEqual(stillOwnerB.first?.value, "synthetic-owner-b")

    let emptyJar = try StagedCookieJar(authOrigin: backend)
    try await jar.replace(with: emptyJar, now: now)
    let afterEmpty = try await jar.cookies(for: request, now: now)
    XCTAssertTrue(afterEmpty.isEmpty)
  }

  func testClearFallsBackToEmptyArchiveOverwriteWhenDeleteFails() async throws {
    let mock = MockPrivateSessionKeychainClient()
    let jar = try store("synthetic-clear-fallback", keychain: mock)
    let now = Date()

    try await jar.receive([cookie(value: "synthetic-secret")], from: request, now: now)

    mock.deleteStatus = errSecIO
    try await jar.clear()
    let afterFallback = try await jar.cookies(for: request, now: now)
    XCTAssertTrue(afterFallback.isEmpty)

    try await jar.receive([cookie(value: "synthetic-next")], from: request, now: now)
    let rewritten = try await jar.cookies(for: request, now: now)
    XCTAssertEqual(rewritten.first?.value, "synthetic-next")

    mock.updateStatus = errSecInteractionNotAllowed
    do {
      try await jar.clear()
      XCTFail("Must fail when both delete and overwrite fallback fail")
    } catch PrivateSessionCookieStore.StorageError.unavailable(let status) {
      XCTAssertEqual(status, errSecInteractionNotAllowed)
    }

    mock.deleteStatus = nil
    mock.updateStatus = nil
    let retained = try await jar.cookies(for: request, now: now)
    XCTAssertEqual(retained.first?.value, "synthetic-next")
  }
}

final class MockPrivateSessionKeychainClient: PrivateSessionKeychainClient, @unchecked Sendable {
  private let lock = NSLock()
  private var storage: [String: Data] = [:]
  private var copyCalls = 0
  private var calls = 0
  var deleteStatus: OSStatus?
  var updateStatus: OSStatus?
  var addStatus: OSStatus?

  var copyCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return copyCalls
  }

  var totalCalls: Int {
    lock.lock()
    defer { lock.unlock() }
    return calls
  }

  private func key(for query: [String: Any]) -> String {
    let service = query[kSecAttrService as String] as? String ?? ""
    let account = query[kSecAttrAccount as String] as? String ?? ""
    return service + "\n" + account
  }

  func copyMatching(_ query: [String: Any]) -> (OSStatus, Data?) {
    lock.lock()
    defer { lock.unlock() }
    copyCalls += 1
    calls += 1
    guard let data = storage[key(for: query)] else { return (errSecItemNotFound, nil) }
    return (errSecSuccess, data)
  }

  func add(_ attributes: [String: Any]) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    calls += 1
    if let addStatus { return addStatus }
    let itemKey = key(for: attributes)
    if storage[itemKey] != nil { return errSecDuplicateItem }
    guard let data = attributes[kSecValueData as String] as? Data else { return errSecParam }
    storage[itemKey] = data
    return errSecSuccess
  }

  func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    calls += 1
    if let updateStatus { return updateStatus }
    let itemKey = key(for: query)
    guard storage[itemKey] != nil else { return errSecItemNotFound }
    guard let data = attributes[kSecValueData as String] as? Data else { return errSecParam }
    storage[itemKey] = data
    return errSecSuccess
  }

  func delete(_ query: [String: Any]) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    calls += 1
    if let deleteStatus { return deleteStatus }
    let itemKey = key(for: query)
    guard storage.removeValue(forKey: itemKey) != nil else { return errSecItemNotFound }
    return errSecSuccess
  }
}
