import Foundation
import LyridEffect
import Network
import React
import XCTest

final class IdentityTransportTests: XCTestCase {
  private let byteLimit = IdentityTransportEngine.maxResponseBytes

  func testDirectBridgeCannotRaiseNativeByteCeiling() throws {
    XCTAssertEqual(IdentityTransportEngine.maxResponseBytes, 65_536)
    let server = try IdentityLoopbackServer { _, connection in
      Self.send(connection)
    }
    defer { server.stop() }
    let module = LyridIdentityTransport()
    defer { module.invalidate() }
    for limit in [byteLimit + 1, Int.max] {
      let completed = expectation(description: "oversized bridge limit rejected")
      module.startRequest(
        "ceiling-\(limit)", convexOrigin: server.origin,
        authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
        body: "{}", maxBytes: NSNumber(value: limit),
        resolve: { result in
          XCTAssertEqual((result as? [String: Any])?["code"] as? String, "invalid_request")
          completed.fulfill()
        },
        reject: { _, _, _ in
          XCTFail("Native failures must use the bounded transport envelope")
          completed.fulfill()
        }
      )
      wait(for: [completed], timeout: 5)
    }
  }

  func testReactNativeModuleRegistration() {
    XCTAssertFalse(LyridIdentityTransport.requiresMainQueueSetup())
    XCTAssertEqual(LyridIdentityTransport.moduleName(), "LyridIdentityTransport")
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains(where: { $0 === LyridIdentityTransport.self }),
      "LyridIdentityTransport must be registered with RCTGetModuleClasses()"
    )
  }

  func testSDKPostAndUtf8ResponsePreserve560() throws {
    let received = expectation(description: "identity POST")
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasPrefix("POST /api/query HTTP/1.1\r\n"))
      XCTAssertTrue(request.lowercased().contains("authorization: bearer synthetic-jwt\r\n"))
      XCTAssertTrue(request.lowercased().contains("convex-client: npm-1.46.0\r\n"))
      XCTAssertTrue(request.hasSuffix(#"{"path":"auth:currentReader","args":[{}]}"#))
      XCTAssertFalse(request.lowercased().contains("\r\ncookie:"))
      received.fulfill()
      Self.send(
        connection, status: "560 Convex Error",
        body: #"{"status":"error","errorMessage":"café"}"#
      )
    }
    defer { server.stop() }
    let result = run(server.origin)
    wait(for: [received], timeout: 5)
    XCTAssertEqual(result["status"] as? Int, 560)
    XCTAssertEqual(result["body"] as? String, #"{"status":"error","errorMessage":"café"}"#)
  }

  func testRedirectDoesNotSendBearerToTarget() throws {
    let targetHit = expectation(description: "redirect target")
    targetHit.isInverted = true
    let target = try IdentityLoopbackServer { _, connection in
      targetHit.fulfill()
      Self.send(connection)
    }
    defer { target.stop() }
    let source = try IdentityLoopbackServer { _, connection in
      Self.send(connection, status: "307 Temporary Redirect", headers: "Location: \(target.origin)/api/query\r\n")
    }
    defer { source.stop() }
    XCTAssertEqual(run(source.origin)["status"] as? Int, 307)
    wait(for: [targetHit], timeout: 0.2)
  }

  func testRawByteLimitBeforeBufferingWithAndWithoutContentLength() throws {
    for chunked in [false, true] {
      let server = try IdentityLoopbackServer { _, connection in
        let body = String(repeating: "é", count: 32_768) + "x"
        let bytes = Data(body.utf8)
        if chunked {
          let response = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
            + "\(String(bytes.count, radix: 16))\r\n\(body)\r\n0\r\n\r\n"
          Self.sendRaw(connection, Data(response.utf8))
        } else {
          Self.send(connection, body: body)
        }
      }
      let result = run(server.origin)
      server.stop()
      XCTAssertEqual(result["code"] as? String, "response_too_large")
      XCTAssertNil(result["body"])
    }
    let server = try IdentityLoopbackServer { _, connection in
      Self.send(connection, body: String(repeating: "é", count: 32_768))
    }
    defer { server.stop() }
    XCTAssertEqual((run(server.origin)["body"] as? String)?.utf8.count, byteLimit)
  }

  func testHTTPFailureDoesNotBecomeBodySizeFailure() throws {
    let server = try IdentityLoopbackServer { _, connection in
      Self.sendRaw(connection, Data(
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 1000000\r\n\r\n".utf8
      ))
    }
    defer { server.stop() }
    let result = run(server.origin)
    XCTAssertEqual(result["status"] as? Int, 403)
    XCTAssertNil(result["code"])
  }

  func testCancellationClosesUnderlyingTaskAndSettlesOnce() throws {
    let received = expectation(description: "request received")
    let closed = expectation(description: "connection closed")
    let settled = expectation(description: "cancelled")
    let server = try IdentityLoopbackServer { _, connection in
      received.fulfill()
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, complete, error in
        XCTAssertTrue(complete || error != nil)
        closed.fulfill()
      }
    }
    defer { server.stop() }
    let engine = IdentityTransportEngine()
    start(engine, origin: server.origin) { result in
      XCTAssertEqual(result["code"] as? String, "cancelled")
      settled.fulfill()
    }
    wait(for: [received], timeout: 5)
    engine.cancelRequest(requestId: "identity-test")
    wait(for: [settled, closed], timeout: 5)
    XCTAssertEqual(engine.activeRequestCount, 0)
    engine.invalidate()
  }

  func testNoAmbientCookiesCredentialsOrCacheAndPreserves401Challenge() throws {
    let hit = expectation(description: "uncached requests")
    hit.expectedFulfillmentCount = 3
    var hits = 0
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertFalse(request.lowercased().contains("\r\ncookie:"))
      XCTAssertTrue(request.lowercased().contains("authorization: bearer synthetic-jwt\r\n"))
      hit.fulfill()
      hits += 1
      Self.send(
        connection, status: hits == 3 ? "401 Unauthorized" : "200 OK",
        headers: "WWW-Authenticate: Basic realm=\"identity-test\"\r\n"
          + "Set-Cookie: identity-reply=private; Path=/\r\n"
          + "Cache-Control: public, max-age=3600\r\n"
      )
    }
    defer { server.stop() }
    let cookie = try XCTUnwrap(HTTPCookie(properties: [
      .domain: "127.0.0.1", .path: "/", .name: "identity-ambient", .value: "private",
    ]))
    let space = URLProtectionSpace(
      host: "127.0.0.1", port: Int(server.port), protocol: "http",
      realm: "identity-test", authenticationMethod: NSURLAuthenticationMethodHTTPBasic
    )
    let credential = URLCredential(user: "ambient", password: "private", persistence: .forSession)
    HTTPCookieStorage.shared.setCookie(cookie)
    URLCredentialStorage.shared.set(credential, for: space)
    defer {
      HTTPCookieStorage.shared.deleteCookie(cookie)
      URLCredentialStorage.shared.remove(credential, for: space)
    }
    for _ in 0..<2 { XCTAssertEqual(run(server.origin)["status"] as? Int, 200) }
    XCTAssertEqual(run(server.origin)["status"] as? Int, 401)
    wait(for: [hit], timeout: 5)
    XCTAssertFalse((HTTPCookieStorage.shared.cookies ?? []).contains { $0.name == "identity-reply" })
  }

  func testRejectsNonOriginAndUnsafeEndpoints() {
    for origin in [
      "http://example.test", "https://user:secret@example.test",
      "https://example.test/api/query", "https://example.test?token=private",
      "https://example.test#fragment", "file:///private/file",
    ] {
      XCTAssertNil(IdentityTransportEngine.queryURL(convexOrigin: origin))
    }
    XCTAssertEqual(
      IdentityTransportEngine.queryURL(convexOrigin: "http://127.0.0.1:3210")?.absoluteString,
      "http://127.0.0.1:3210/api/query"
    )
  }

  private func start(
    _ engine: IdentityTransportEngine, origin: String,
    completion: @escaping ([String: Any]) -> Void
  ) {
    engine.startRequest(
      requestId: "identity-test", convexOrigin: origin,
      authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
      body: #"{"path":"auth:currentReader","args":[{}]}"#,
      maxBytes: byteLimit, completion: completion
    )
  }

  private func run(_ origin: String) -> [String: Any] {
    let completed = expectation(description: "identity response")
    let engine = IdentityTransportEngine()
    var result: [String: Any] = [:]
    start(engine, origin: origin) {
      result = $0
      completed.fulfill()
    }
    wait(for: [completed], timeout: 5)
    XCTAssertEqual(engine.activeRequestCount, 0)
    engine.invalidate()
    return result
  }

  private static func send(
    _ connection: NWConnection, status: String = "200 OK",
    headers: String = "", body: String = ""
  ) {
    sendRaw(connection, Data((
      "HTTP/1.1 \(status)\r\n\(headers)Content-Length: \(body.utf8.count)\r\n"
        + "Connection: close\r\n\r\n\(body)"
    ).utf8))
  }

  private static func sendRaw(_ connection: NWConnection, _ data: Data) {
    connection.send(content: data, completion: .contentProcessed { _ in connection.cancel() })
  }
}

private final class IdentityLoopbackServer {
  private(set) var port: UInt16 = 0
  var origin: String { "http://127.0.0.1:\(port)" }
  private let listener: NWListener
  private let queue = DispatchQueue(label: "lyrid.test.identity-loopback")
  private var connections: [NWConnection] = []

  init(handler: @escaping (String, NWConnection) -> Void) throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
    listener = try NWListener(using: parameters)
    let ready = DispatchSemaphore(value: 0)
    var failure: NWError?
    listener.stateUpdateHandler = { state in
      if case .ready = state { ready.signal() }
      if case .failed(let error) = state { failure = error; ready.signal() }
    }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return }
      self.connections.append(connection)
      connection.start(queue: self.queue)
      self.read(connection, buffer: Data(), handler: handler)
    }
    listener.start(queue: queue)
    guard ready.wait(timeout: .now() + 5) == .success else {
      listener.cancel()
      throw NSError(domain: "IdentityLoopbackServer", code: 1)
    }
    if let failure { throw failure }
    port = try XCTUnwrap(listener.port?.rawValue)
  }

  func stop() {
    queue.sync {
      listener.cancel()
      for connection in connections { connection.cancel() }
      connections.removeAll()
    }
  }

  private func read(
    _ connection: NWConnection, buffer: Data,
    handler: @escaping (String, NWConnection) -> Void
  ) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8_192) {
      [weak self] data, _, complete, _ in
      guard let self else { return }
      var buffer = buffer
      if let data { buffer.append(data) }
      if let separator = buffer.range(of: Data("\r\n\r\n".utf8)) {
        let head = String(decoding: buffer[..<separator.lowerBound], as: UTF8.self)
        let length = head.components(separatedBy: "\r\n").first {
          $0.lowercased().hasPrefix("content-length:")
        }?.split(separator: ":").last.flatMap { Int($0.trimmingCharacters(in: .whitespaces)) } ?? 0
        if buffer.count - separator.upperBound >= length {
          handler(String(decoding: buffer, as: UTF8.self), connection)
          return
        }
      }
      if complete { connection.cancel(); return }
      self.read(connection, buffer: buffer, handler: handler)
    }
  }
}
