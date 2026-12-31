import Foundation
import LyridEffect
import Network
import React
import XCTest

final class DiscoveryTransportTests: XCTestCase {
  func testSuccessAndIncrementalUtf8StreamingAndHandoff() throws {
    let lock = NSLock()
    let firstChunkReceived = DispatchSemaphore(value: 0)
    var observedRequests: [ParsedHttpRequest] = []

    let server = try LoopbackHttpServer { request, connection in
      lock.lock()
      observedRequests.append(request)
      lock.unlock()

      if request.path == "/api/mobile/config" {
        let json = #"{"version":1,"note":"café"}"#
        let bytes = Array(json.utf8)
        let splitIndex = (bytes.firstIndex(of: 0xC3) ?? 5) + 1
        let firstChunk = Data(bytes[0..<splitIndex])
        let secondChunk = Data(bytes[splitIndex...])
        let header =
          "HTTP/1.1 200 OK\r\n"
          + "Content-Type: application/json; charset=utf-8\r\n"
          + "Transfer-Encoding: chunked\r\n"
          + "Connection: close\r\n\r\n"
        connection.sendRaw(Data(header.utf8)) {
          connection.sendChunk(firstChunk) {
            DispatchQueue.global().async {
              XCTAssertEqual(firstChunkReceived.wait(timeout: .now() + 5), .success)
              connection.sendChunk(secondChunk) {
                connection.sendRaw(Data("0\r\n\r\n".utf8)) {
                  connection.close()
                }
              }
            }
          }
        }
        return
      }

      if request.path == "/api/auth/ios-handoff/capabilities" {
        connection.sendSimpleResponse(
          status: "200 OK",
          headers: ["Content-Type": "application/json"],
          body: Data(#"{"browserPasskeySignIn":true}"#.utf8)
        )
        return
      }

      connection.sendSimpleResponse(status: "404 Not Found", headers: [:], body: Data())
    }
    defer { server.stop() }

    let configResult = runEngineRequest(
      url: "\(server.origin)/api/mobile/config",
      requestId: "req-config",
      onChunk: { firstChunkReceived.signal() }
    )
    XCTAssertEqual(configResult.status, 200)
    XCTAssertEqual(configResult.url, "\(server.origin)/api/mobile/config")
    XCTAssertEqual(configResult.headers["content-type"], "application/json; charset=utf-8")
    XCTAssertGreaterThanOrEqual(configResult.chunks.count, 2)
    XCTAssertEqual(String(data: configResult.combinedBody, encoding: .utf8), #"{"version":1,"note":"café"}"#)
    XCTAssertTrue(configResult.completed)
    XCTAssertNil(configResult.errorCode)

    let handoffResult = runEngineRequest(
      url: "\(server.origin)/api/auth/ios-handoff/capabilities",
      requestId: "req-handoff"
    )
    XCTAssertEqual(handoffResult.status, 200)
    XCTAssertEqual(
      String(data: handoffResult.combinedBody, encoding: .utf8),
      #"{"browserPasskeySignIn":true}"#
    )
    XCTAssertTrue(handoffResult.completed)

    lock.lock()
    let requests = observedRequests
    lock.unlock()
    XCTAssertEqual(requests.count, 2)
    for req in requests {
      XCTAssertEqual(req.method, "GET")
      XCTAssertEqual(req.headers["accept"], "application/json")
      XCTAssertEqual(req.headers["cache-control"], "no-store")
      XCTAssertNil(req.headers["cookie"])
      XCTAssertNil(req.headers["authorization"])
      XCTAssertNil(req.headers["traceparent"])
      XCTAssertNil(req.headers["b3"])
    }
  }

  func testCookieIsolationAgainstSharedStorageAndSetCookie() throws {
    let lock = NSLock()
    var seenCookies: [String?] = []

    let server = try LoopbackHttpServer { request, connection in
      lock.lock()
      seenCookies.append(request.headers["cookie"])
      lock.unlock()
      connection.sendSimpleResponse(
        status: "200 OK",
        headers: [
          "Content-Type": "application/json",
          "Set-Cookie": "lyrid_ambient=secret; Path=/",
        ],
        body: Data(#"{"ok":true}"#.utf8)
      )
    }
    defer { server.stop() }

    let seededCookie = HTTPCookie(properties: [
      .domain: "127.0.0.1",
      .path: "/",
      .name: "ambient_shared_cookie",
      .value: "do-not-send",
    ])
    XCTAssertNotNil(seededCookie)
    if let seededCookie {
      HTTPCookieStorage.shared.setCookie(seededCookie)
    }
    addTeardownBlock {
      if let cookies = HTTPCookieStorage.shared.cookies {
        for cookie in cookies where cookie.name == "ambient_shared_cookie" || cookie.name == "lyrid_ambient" {
          HTTPCookieStorage.shared.deleteCookie(cookie)
        }
      }
    }

    let first = runEngineRequest(url: "\(server.origin)/api/mobile/config", requestId: "cookie-1")
    let second = runEngineRequest(url: "\(server.origin)/api/mobile/config", requestId: "cookie-2")

    XCTAssertEqual(first.status, 200)
    XCTAssertEqual(second.status, 200)
    lock.lock()
    let cookies = seenCookies
    lock.unlock()
    XCTAssertEqual(cookies, [nil, nil])

    let storedNames = (HTTPCookieStorage.shared.cookies ?? []).map(\.name)
    XCTAssertFalse(storedNames.contains("lyrid_ambient"))
  }

  func testCredentialIsolationCancelsAuthChallenge() throws {
    let lock = NSLock()
    var hitCount = 0
    var seenAuthHeaders: [String?] = []

    let server = try LoopbackHttpServer { request, connection in
      lock.lock()
      hitCount += 1
      seenAuthHeaders.append(request.headers["authorization"])
      lock.unlock()
      connection.sendSimpleResponse(
        status: "401 Unauthorized",
        headers: [
          "WWW-Authenticate": #"Basic realm="lyrid-test""#,
          "Content-Type": "text/plain",
        ],
        body: Data("Unauthorized".utf8)
      )
    }
    defer { server.stop() }

    let space = URLProtectionSpace(
      host: "127.0.0.1",
      port: Int(server.port),
      protocol: NSURLProtectionSpaceHTTP,
      realm: "lyrid-test",
      authenticationMethod: NSURLAuthenticationMethodHTTPBasic
    )
    let credential = URLCredential(user: "reader", password: "secret", persistence: .forSession)
    URLCredentialStorage.shared.set(credential, for: space)
    addTeardownBlock {
      URLCredentialStorage.shared.remove(credential, for: space)
    }

    let result = runEngineRequest(url: "\(server.origin)/api/mobile/config", requestId: "auth-1")
    lock.lock()
    let count = hitCount
    let authHeaders = seenAuthHeaders
    lock.unlock()

    XCTAssertEqual(count, 1)
    XCTAssertEqual(authHeaders, [nil])
    // Cancelling the challenge either returns the 401 or completes with cancelled/network without sending credentials.
    XCTAssertTrue(result.status == 401 || result.errorCode != nil)
  }

  func testNoCacheIgnoresSharedCacheAndServerCacheHeaders() throws {
    let lock = NSLock()
    var hitCount = 0
    var seenConditionalHeaders: [String?] = []

    let server = try LoopbackHttpServer { request, connection in
      lock.lock()
      hitCount += 1
      let current = hitCount
      seenConditionalHeaders.append(request.headers["if-none-match"])
      lock.unlock()
      connection.sendSimpleResponse(
        status: "200 OK",
        headers: [
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=3600",
          "ETag": #""v1""#,
        ],
        body: Data(#"{"hit":\#(current)}"#.utf8)
      )
    }
    defer { server.stop() }

    let urlString = "\(server.origin)/api/mobile/config"
    let first = runEngineRequest(url: urlString, requestId: "cache-1")
    let second = runEngineRequest(url: urlString, requestId: "cache-2")

    XCTAssertEqual(String(data: first.combinedBody, encoding: .utf8), #"{"hit":1}"#)
    XCTAssertEqual(String(data: second.combinedBody, encoding: .utf8), #"{"hit":2}"#)
    lock.lock()
    let count = hitCount
    let conditionals = seenConditionalHeaders
    lock.unlock()
    XCTAssertEqual(count, 2)
    XCTAssertEqual(conditionals, [nil, nil])

    let url = try XCTUnwrap(URL(string: urlString))
    XCTAssertNil(URLCache.shared.cachedResponse(for: URLRequest(url: url)))
  }

  func testManualRedirectsNeverFollowLocation() throws {
    let lock = NSLock()
    var targetHits = 0

    let targetServer = try LoopbackHttpServer { _, connection in
      lock.lock()
      targetHits += 1
      lock.unlock()
      connection.sendSimpleResponse(
        status: "200 OK",
        headers: ["Content-Type": "application/json"],
        body: Data(#"{"redirected":true}"#.utf8)
      )
    }
    defer { targetServer.stop() }

    let redirectServer = try LoopbackHttpServer { _, connection in
      connection.sendSimpleResponse(
        status: "302 Found",
        headers: ["Location": "\(targetServer.origin)/api/mobile/config"],
        body: Data()
      )
    }
    defer { redirectServer.stop() }

    let result = runEngineRequest(
      url: "\(redirectServer.origin)/api/mobile/config",
      requestId: "redirect-1"
    )
    XCTAssertEqual(result.status, 302)
    XCTAssertEqual(result.url, "\(redirectServer.origin)/api/mobile/config")
    XCTAssertTrue(result.completed)

    lock.lock()
    let hits = targetHits
    lock.unlock()
    XCTAssertEqual(hits, 0)
  }

  func testBoundedBytesCancelsDeclaredOversizeAndChunkedOverflow() throws {
    let declaredServer = try LoopbackHttpServer { _, connection in
      let header =
        "HTTP/1.1 200 OK\r\n"
        + "Content-Type: application/json\r\n"
        + "Content-Length: 999999\r\n"
        + "Connection: close\r\n\r\n"
      connection.sendRaw(Data((header + "{").utf8)) {
        // CFNetwork waits for body data before delivering response headers.
        // Keep the body unfinished and require cancellation before forwarding any bytes.
      }
    }
    defer { declaredServer.stop() }

    let declaredResult = runEngineRequest(
      url: "\(declaredServer.origin)/api/mobile/config",
      requestId: "oversize-declared"
    )
    XCTAssertEqual(declaredResult.status, 200)
    XCTAssertEqual(declaredResult.headers["content-length"], "999999")
    XCTAssertEqual(declaredResult.combinedBody.count, 0)
    XCTAssertEqual(declaredResult.errorCode, "response_too_large")

    let chunkedServer = try LoopbackHttpServer { _, connection in
      let header =
        "HTTP/1.1 200 OK\r\n"
        + "Content-Type: application/json\r\n"
        + "Transfer-Encoding: chunked\r\n"
        + "Connection: close\r\n\r\n"
      let chunk = Data(repeating: 0x78, count: 4_096)
      connection.sendRaw(Data(header.utf8)) {
        func sendNext(_ remaining: Int) {
          guard remaining > 0 else {
            connection.sendRaw(Data("0\r\n\r\n".utf8)) { connection.close() }
            return
          }
          connection.sendChunk(chunk) {
            sendNext(remaining - 1)
          }
        }
        sendNext(16)
      }
    }
    defer { chunkedServer.stop() }

    // Passing a huge maxBytes still clamps to hardMaxResponseBytes (16 KiB).
    let chunkedResult = runEngineRequest(
      url: "\(chunkedServer.origin)/api/mobile/config",
      requestId: "oversize-chunked",
      maxBytes: 1_000_000
    )
    XCTAssertEqual(chunkedResult.status, 200)
    XCTAssertEqual(
      chunkedResult.combinedBody.count,
      DiscoveryTransportEngine.hardMaxResponseBytes + 1
    )
    XCTAssertEqual(chunkedResult.errorCode, "response_too_large")
  }

  func testStreamingAbortAndEngineInvalidationCleanup() throws {
    let server = try LoopbackHttpServer { _, connection in
      let header =
        "HTTP/1.1 200 OK\r\n"
        + "Content-Type: application/json\r\n"
        + "Transfer-Encoding: chunked\r\n\r\n"
      connection.sendRaw(Data(header.utf8)) {
        connection.sendChunk(Data(#"{"ver"#.utf8)) {
          // Hold open until client cancels.
        }
      }
    }
    defer { server.stop() }

    let firstChunkExpectation = expectation(description: "first chunk received")
    let cancelledExpectation = expectation(description: "request cancelled")
    let lock = NSLock()
    var receivedErrorCode: String?
    var chunkCount = 0

    let engine = DiscoveryTransportEngine { event in
      guard let kind = event["kind"] as? String else { return }
      lock.lock()
      defer { lock.unlock() }
      if kind == "chunk" {
        chunkCount += 1
        if chunkCount == 1 {
          firstChunkExpectation.fulfill()
        }
      } else if kind == "error" {
        receivedErrorCode = event["code"] as? String
        cancelledExpectation.fulfill()
      }
    }

    engine.startRequest(
      requestId: "stalled-1",
      urlString: "\(server.origin)/api/mobile/config"
    )
    wait(for: [firstChunkExpectation], timeout: 5.0)
    XCTAssertEqual(engine.activeRequestCount, 1)

    engine.cancelRequest(requestId: "stalled-1")
    wait(for: [cancelledExpectation], timeout: 5.0)
    XCTAssertEqual(engine.activeRequestCount, 0)
    lock.lock()
    let code = receivedErrorCode
    lock.unlock()
    XCTAssertEqual(code, "cancelled")

    // Starting another stalled request and invalidating cleans up all active tasks.
    let secondChunkExpectation = expectation(description: "second request chunk")
    let invalidatingEngine = DiscoveryTransportEngine { event in
      if (event["kind"] as? String) == "chunk" {
        secondChunkExpectation.fulfill()
      }
    }
    invalidatingEngine.startRequest(
      requestId: "stalled-2",
      urlString: "\(server.origin)/api/mobile/config"
    )
    wait(for: [secondChunkExpectation], timeout: 5.0)
    XCTAssertEqual(invalidatingEngine.activeRequestCount, 1)
    invalidatingEngine.invalidate()
    XCTAssertEqual(invalidatingEngine.activeRequestCount, 0)

    // Requests after invalidate are ignored and leave activeRequestCount at 0.
    invalidatingEngine.startRequest(
      requestId: "after-invalidate",
      urlString: "\(server.origin)/api/mobile/config"
    )
    XCTAssertEqual(invalidatingEngine.activeRequestCount, 0)
  }

  func testCancellationWhileWaitingForResponseHeaders() throws {
    let requested = expectation(description: "header-only request received")
    let cancelled = expectation(description: "header-only request cancelled")
    let server = try LoopbackHttpServer { _, connection in
      connection.sendRaw(Data("HTTP/1.1 200 OK\r\nContent-Length: 999999\r\n\r\n".utf8))
      requested.fulfill()
    }
    defer { server.stop() }
    let engine = DiscoveryTransportEngine { event in
      XCTAssertNotEqual(event["kind"] as? String, "chunk")
      if event["kind"] as? String == "error" {
        XCTAssertEqual(event["code"] as? String, "cancelled")
        cancelled.fulfill()
      }
    }
    defer { engine.invalidate() }
    engine.startRequest(requestId: "header-only", urlString: "\(server.origin)/api/mobile/config")
    wait(for: [requested], timeout: 5)
    engine.cancelRequest(requestId: "header-only")
    wait(for: [cancelled], timeout: 5)
    XCTAssertEqual(engine.activeRequestCount, 0)
  }

  func testSeparateEnginesKeepTheirCallbacksOnTheirOwnQueue() {
    let key = DispatchSpecificKey<Bool>()
    let secondQueue = DispatchQueue(label: "lyrid.test.second-engine")
    secondQueue.setSpecific(key: key, value: true)
    let second = DiscoveryTransportEngine(queue: secondQueue) { _ in
      XCTAssertEqual(DispatchQueue.getSpecific(key: key), true)
    }
    let first = DiscoveryTransportEngine { _ in
      second.startRequest(requestId: "second", urlString: "file:///invalid")
    }
    first.startRequest(requestId: "first", urlString: "file:///invalid")
    first.invalidate()
    second.invalidate()
  }

  func testRejectsArbitraryPrivilegedNetworkingURLs() {
    let disallowed = [
      "",
      "file:///etc/passwd",
      "data:application/json,{}",
      "http://example.com/api/mobile/config",
      "http://192.168.1.10/api/mobile/config",
      "https://example.com/",
      "https://example.com/admin",
      "https://example.com/api/notes",
      "https://example.com/api/mobile/config/extra",
      "https://example.com/ios-handoff/capabilities",
      "https://example.com/api/mobile/config?token=1",
      "https://example.com/api/mobile/config#frag",
      "https://user:pass@example.com/api/mobile/config",
      "https://example.com/api/auth/../mobile/config",
      "https://example.com/api/auth//ios-handoff/capabilities",
      "https://example.com/api/auth/%2e%2e/mobile/config",
      "http://127.0.0.1:0/api/mobile/config",
    ]

    for raw in disallowed {
      XCTAssertNil(
        DiscoveryTransportEngine.validatedDiscoveryURL(raw),
        "Expected URL to be rejected: \(raw)"
      )
      let result = runEngineRequest(url: raw, requestId: "bad-\(raw.hashValue)")
      XCTAssertEqual(result.errorCode, "invalid_request", "Expected invalid_request for: \(raw)")
      XCTAssertNil(result.status)
    }

    XCTAssertNotNil(
      DiscoveryTransportEngine.validatedDiscoveryURL("https://reader.bhekani.com/api/mobile/config")
    )
    XCTAssertNotNil(
      DiscoveryTransportEngine.validatedDiscoveryURL(
        "https://read.example.org:8443/api/auth/ios-handoff/capabilities"
      )
    )
    XCTAssertNotNil(
      DiscoveryTransportEngine.validatedDiscoveryURL("http://127.0.0.1:3000/api/mobile/config")
    )
    XCTAssertNotNil(
      DiscoveryTransportEngine.validatedDiscoveryURL("http://[::1]:3000/api/mobile/config")
    )
  }

  func testReactNativeModuleRegistrationAndExports() {
    XCTAssertFalse(LyridDiscoveryTransport.requiresMainQueueSetup())
    XCTAssertEqual(LyridDiscoveryTransport.moduleName(), "LyridDiscoveryTransport")
    let module = LyridDiscoveryTransport()
    XCTAssertEqual(module.supportedEvents(), [DiscoveryTransportEngine.eventName])
    let registeredClasses = RCTGetModuleClasses() ?? []
    XCTAssertTrue(
      registeredClasses.contains(where: { $0 === LyridDiscoveryTransport.self }),
      "LyridDiscoveryTransport must be registered with RCTGetModuleClasses()"
    )
  }

  // MARK: - Helpers

  private struct EngineRunResult {
    var status: Int?
    var url: String?
    var headers: [String: String] = [:]
    var chunks: [Data] = []
    var completed = false
    var errorCode: String?

    var combinedBody: Data {
      chunks.reduce(into: Data()) { $0.append($1) }
    }
  }

  private func runEngineRequest(
    url: String,
    requestId: String,
    maxBytes: Int = DiscoveryTransportEngine.defaultMaxResponseBytes,
    onChunk: @escaping () -> Void = {}
  ) -> EngineRunResult {
    let done = expectation(description: "request \(requestId) finished")
    let lock = NSLock()
    var result = EngineRunResult()

    let engine = DiscoveryTransportEngine { event in
      guard let kind = event["kind"] as? String else { return }
      lock.lock()
      defer { lock.unlock() }
      switch kind {
      case "response":
        result.status = event["status"] as? Int
        result.url = event["url"] as? String
        result.headers = (event["headers"] as? [String: String]) ?? [:]
      case "chunk":
        if let base64 = event["dataBase64"] as? String,
          let data = Data(base64Encoded: base64)
        {
          result.chunks.append(data)
          onChunk()
        }
      case "complete":
        result.completed = true
        done.fulfill()
      case "error":
        result.errorCode = event["code"] as? String
        done.fulfill()
      default:
        break
      }
    }

    engine.startRequest(requestId: requestId, urlString: url, maxBytes: maxBytes)
    wait(for: [done], timeout: 5.0)
    XCTAssertEqual(engine.activeRequestCount, 0)
    engine.invalidate()
    return result
  }
}

// MARK: - Synthetic loopback HTTP/1.1 test server

private struct ParsedHttpRequest {
  let method: String
  let path: String
  let headers: [String: String]
}

private final class LoopbackConnection {
  private let connection: NWConnection

  init(_ connection: NWConnection) {
    self.connection = connection
  }

  func sendRaw(_ data: Data, completion: @escaping () -> Void = {}) {
    connection.send(
      content: data,
      completion: .contentProcessed { _ in completion() }
    )
  }

  func sendChunk(_ data: Data, completion: @escaping () -> Void = {}) {
    var payload = Data("\(String(data.count, radix: 16))\r\n".utf8)
    payload.append(data)
    payload.append(Data("\r\n".utf8))
    sendRaw(payload, completion: completion)
  }

  func sendSimpleResponse(status: String, headers: [String: String], body: Data) {
    var lines = ["HTTP/1.1 \(status)"]
    for (key, value) in headers {
      lines.append("\(key): \(value)")
    }
    lines.append("Content-Length: \(body.count)")
    lines.append("Connection: close")
    var response = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
    response.append(body)
    sendRaw(response) { [weak self] in
      self?.close()
    }
  }

  func close() {
    connection.cancel()
  }
}

private final class LoopbackHttpServer {
  private(set) var port: UInt16 = 0
  var origin: String { "http://127.0.0.1:\(port)" }

  private let listener: NWListener
  private let queue = DispatchQueue(label: "lyrid.test.loopback-server")
  private var connections: [NWConnection] = []

  init(handler: @escaping (ParsedHttpRequest, LoopbackConnection) -> Void) throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
      host: .ipv4(.loopback),
      port: .any
    )
    let listener = try NWListener(using: parameters)
    self.listener = listener

    let ready = DispatchSemaphore(value: 0)
    var boundPort: UInt16 = 0
    var startupError: Error?

    listener.stateUpdateHandler = { state in
      switch state {
      case .ready:
        boundPort = listener.port?.rawValue ?? 0
        ready.signal()
      case .failed(let error):
        startupError = error
        ready.signal()
      default:
        break
      }
    }

    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return }
      self.connections.append(connection)
      connection.start(queue: self.queue)
      self.readRequest(on: connection, buffer: Data(), handler: handler)
    }

    listener.start(queue: queue)
    ready.wait()
    if let startupError {
      throw startupError
    }
    guard boundPort > 0 else {
      throw NSError(domain: "LoopbackHttpServer", code: 1)
    }
    self.port = boundPort
  }

  func stop() {
    queue.sync {
      listener.cancel()
      for connection in connections {
        connection.cancel()
      }
      connections.removeAll()
    }
  }

  private func readRequest(
    on connection: NWConnection,
    buffer: Data,
    handler: @escaping (ParsedHttpRequest, LoopbackConnection) -> Void
  ) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8_192) {
      [weak self] data, _, isComplete, _ in
      guard let self else { return }
      var combined = buffer
      if let data { combined.append(data) }
      if let range = combined.range(of: Data("\r\n\r\n".utf8)) {
        let headerData = combined[..<range.lowerBound]
        if let parsed = Self.parseRequest(headerData) {
          handler(parsed, LoopbackConnection(connection))
        } else {
          connection.cancel()
        }
        return
      }
      if isComplete {
        connection.cancel()
        return
      }
      self.readRequest(on: connection, buffer: combined, handler: handler)
    }
  }

  private static func parseRequest(_ data: Data) -> ParsedHttpRequest? {
    guard let text = String(data: data, encoding: .utf8) else { return nil }
    let lines = text.components(separatedBy: "\r\n")
    guard let requestLine = lines.first else { return nil }
    let parts = requestLine.split(separator: " ")
    guard parts.count >= 2 else { return nil }
    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      headers[key] = value
    }
    return ParsedHttpRequest(method: String(parts[0]), path: String(parts[1]), headers: headers)
  }
}
