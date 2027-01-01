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

  func testNoteBridgeForwardsPinnedSDKEnvelopesWithoutExtraHeaders() throws {
    let bodies = [
      #"{"path":"userNotes:create","format":"convex_encoded_json","args":[{"articleId":"synthetic-article","selectedText":"café","content":"<p>draft</p>","contentPlain":"draft","clientKey":"synthetic-key"}]}"#,
      #"{"path":"userNotes:update","format":"convex_encoded_json","args":[{"noteId":"synthetic-note","content":"<p>edited</p>","contentPlain":"edited"}]}"#,
      #"{"path":"userNotes:remove","format":"convex_encoded_json","args":[{"noteId":"synthetic-note"}]}"#,
    ]
    let received = expectation(description: "note mutations")
    received.expectedFulfillmentCount = bodies.count
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasPrefix("POST /api/mutation HTTP/1.1\r\n"))
      XCTAssertTrue(bodies.contains { request.hasSuffix($0) })
      let headers = request.components(separatedBy: "\r\n\r\n")[0].lowercased() + "\r\n"
      XCTAssertTrue(headers.contains("\r\nauthorization: bearer synthetic-jwt\r\n"))
      XCTAssertTrue(headers.contains("\r\nconvex-client: npm-1.46.0\r\n"))
      for name in ["cookie:", "traceparent:", "tracestate:", "baggage:"] {
        XCTAssertFalse(headers.contains("\r\n\(name)"))
      }
      received.fulfill()
      Self.send(connection, body: #"{"status":"success","value":null}"#)
    }
    defer { server.stop() }
    let module = LyridIdentityTransport()
    defer { module.invalidate() }
    for (index, body) in bodies.enumerated() {
      let completed = expectation(description: "note bridge response")
      module.startNoteMutation(
        "note-\(index)", convexOrigin: server.origin,
        authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
        body: body, maxBytes: NSNumber(value: byteLimit),
        resolve: { result in
          let reply = result as? [String: Any]
          XCTAssertEqual(reply?["status"] as? Int, 200)
          XCTAssertEqual(reply?["body"] as? String, #"{"status":"success","value":null}"#)
          XCTAssertEqual(reply?["mayHaveDispatched"] as? Bool, true)
          completed.fulfill()
        },
        reject: { _, _, _ in
          XCTFail("Native failures must use the bounded transport envelope")
          completed.fulfill()
        }
      )
      wait(for: [completed], timeout: 5)
    }
    wait(for: [received], timeout: 5)
  }

  func testNoteMutationRejectsOtherOperationsAndMalformedEnvelopesBeforeDispatch() throws {
    let received = expectation(description: "invalid mutation must not dispatch")
    received.isInverted = true
    let server = try IdentityLoopbackServer { _, connection in
      received.fulfill()
      Self.send(connection)
    }
    defer { server.stop() }
    let bodies = [
      "not-json",
      #"{"path":"auth:currentReader","format":"convex_encoded_json","args":[{}]}"#,
      #"{"path":"userNotes:retryIndex","format":"convex_encoded_json","args":[{}]}"#,
      #"{"path":"userNotes:create","format":"json","args":[{}]}"#,
      #"{"path":"userNotes:create","format":"convex_encoded_json","args":[]}"#,
      #"{"path":"userNotes:create","format":"convex_encoded_json","args":[{},{}]}"#,
      #"{"path":"userNotes:create","format":"convex_encoded_json","args":["private-draft"]}"#,
    ]
    for body in bodies {
      let reply = run(server.origin, kind: .noteMutation, body: body)
      XCTAssertEqual(reply["code"] as? String, "invalid_request")
      XCTAssertEqual(reply["mayHaveDispatched"] as? Bool, false)
      XCTAssertEqual(Set(reply.keys), ["kind", "code", "mayHaveDispatched"])
    }
    wait(for: [received], timeout: 0.2)
  }

  func testNoteMutationRequestCeilingCountsSerializedUTF8BeforeDispatch() throws {
    let prefix = #"{"path":"userNotes:create","format":"convex_encoded_json","args":[{"content":""#
    let suffix = #""}]}"#
    let padding = IdentityTransportEngine.maxNoteMutationRequestBytes - prefix.utf8.count - suffix.utf8.count
    let body = prefix + String(repeating: "é", count: padding / 2)
      + String(repeating: "x", count: padding % 2) + suffix
    XCTAssertEqual(body.utf8.count, IdentityTransportEngine.maxNoteMutationRequestBytes)
    let received = expectation(description: "only the bounded request arrives")
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasSuffix(body))
      received.fulfill()
      Self.send(connection)
    }
    defer { server.stop() }
    let oversized = run(server.origin, kind: .noteMutation, body: body + " ")
    XCTAssertEqual(oversized["code"] as? String, "invalid_request")
    XCTAssertEqual(oversized["mayHaveDispatched"] as? Bool, false)
    XCTAssertEqual(run(server.origin, kind: .noteMutation, body: body)["status"] as? Int, 200)
    wait(for: [received], timeout: 5)
  }

  func testNoteBridgeCannotRaiseResponseCeiling() {
    let module = LyridIdentityTransport()
    defer { module.invalidate() }
    let completed = expectation(description: "note limit refused")
    module.startNoteMutation(
      "note-ceiling", convexOrigin: "https://synthetic.invalid",
      authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
      body: #"{"path":"userNotes:remove","format":"convex_encoded_json","args":[{}]}"#,
      maxBytes: NSNumber(value: byteLimit + 1),
      resolve: { result in
        let reply = result as? [String: Any]
        XCTAssertEqual(reply?["code"] as? String, "invalid_request")
        XCTAssertEqual(reply?["mayHaveDispatched"] as? Bool, false)
        completed.fulfill()
      },
      reject: { _, _, _ in
        XCTFail("Native failures must use the bounded transport envelope")
        completed.fulfill()
      }
    )
    wait(for: [completed], timeout: 5)
  }

  func testSDKPostAndUtf8ResponsePreserve560() throws {
    let received = expectation(description: "query POST")
    received.expectedFulfillmentCount = 2
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasPrefix("POST /api/query HTTP/1.1\r\n"))
      XCTAssertTrue(request.lowercased().contains("authorization: bearer synthetic-jwt\r\n"))
      XCTAssertTrue(request.lowercased().contains("convex-client: npm-1.46.0\r\n"))
      XCTAssertTrue(
        request.hasSuffix(#"{"path":"auth:currentReader","args":[{}]}"#)
          || request.hasSuffix(#"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{"noteId":"synthetic-note"}]}"#)
      )
      XCTAssertFalse(request.lowercased().contains("\r\ncookie:"))
      received.fulfill()
      Self.send(
        connection, status: "560 Convex Error",
        body: #"{"status":"error","errorMessage":"café"}"#
      )
    }
    defer { server.stop() }
    for kind in [IdentityTransportEngine.RequestKind.identityQuery, .noteQuery] {
      let result = run(server.origin, kind: kind)
      XCTAssertEqual(result["status"] as? Int, 560)
      XCTAssertEqual(result["body"] as? String, #"{"status":"error","errorMessage":"café"}"#)
    }
    wait(for: [received], timeout: 5)
  }

  func testNoteQueryBridgeForwardsSDKNotesAndAccessWithLargeReplies() throws {
    let bodies = [
      #"{"path":"userNotes:listByArticle","format":"convex_encoded_json","args":[{"articleId":"synthetic-article"}]}"#,
      #"{"path":"userNotes:listByArticle","format":"convex_encoded_json","args":[{"articleId":"synthetic-article","unitIndex":2}]}"#,
      #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{"noteId":"synthetic-note"}]}"#,
    ]
    let rows = (0..<10).map { index in
      #"{"_id":"synthetic-\#(index)","_creationTime":123,"articleId":"synthetic-article","selectedText":"café","clientKey":"key-\#(index)","content":""#
        + String(repeating: #"\u0061"#, count: 128_000)
        + #"","contentPlain":""# + String(repeating: #"\u0061"#, count: 32_000) + #""}"#
    }.joined(separator: ",")
    let response = #"{"status":"success","value":[\#(rows)],"logLines":[]}"#
    XCTAssertGreaterThan(response.utf8.count, 2_000_000)
    XCTAssertLessThan(response.utf8.count, IdentityTransportEngine.maxNoteQueryResponseBytes)
    let text = String(repeating: "x", count: 70_000)
    let fixtures = bodies.map { (body: $0, response: response) } + [
      (
        body: #"{"path":"articleMetadata:headers","format":"convex_encoded_json","args":[{"articleIds":["synthetic-article"]}]}"#,
        response: #"{"status":"success","value":[{"articleId":"synthetic-article","article":{"title":"Synthetic","url":"https://example.invalid/\#(text)"}}]}"#
      ),
      (
        body: #"{"path":"readerBootstrap:get","format":"convex_encoded_json","args":[{"articleId":"synthetic-article","unitIndex":2}]}"#,
        response: #"{"status":"success","value":{"article":{"_id":"synthetic-article","content":"\#(text)","contentHtml":"<p>\#(text)</p>"},"isBook":true,"unitIndex":2,"unitKey":"synthetic-unit","missingUnit":false}}"#
      ),
    ]
    let received = expectation(description: "note reads")
    received.expectedFulfillmentCount = fixtures.count
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasPrefix("POST /api/query HTTP/1.1\r\n"))
      guard let fixture = fixtures.first(where: { request.hasSuffix($0.body) }) else {
        XCTFail("Unexpected query envelope")
        connection.cancel()
        return
      }
      let headers = request.components(separatedBy: "\r\n\r\n")[0].lowercased() + "\r\n"
      XCTAssertTrue(headers.contains("\r\nauthorization: bearer synthetic-jwt\r\n"))
      XCTAssertTrue(headers.contains("\r\nconvex-client: npm-1.46.0\r\n"))
      for name in ["cookie:", "traceparent:", "tracestate:", "baggage:"] {
        XCTAssertFalse(headers.contains("\r\n\(name)"))
      }
      received.fulfill()
      Self.send(connection, body: fixture.response)
    }
    defer { server.stop() }
    let module = LyridIdentityTransport()
    defer { module.invalidate() }
    for (index, fixture) in fixtures.enumerated() {
      let completed = expectation(description: "bounded note query reply")
      module.startNoteQuery(
        "read-\(index)", convexOrigin: server.origin,
        authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
        body: fixture.body, maxBytes: NSNumber(value: IdentityTransportEngine.maxNoteQueryResponseBytes),
        resolve: { result in
          let reply = result as? [String: Any]
          XCTAssertEqual(reply?["status"] as? Int, 200)
          XCTAssertEqual(reply?["body"] as? String, fixture.response)
          XCTAssertEqual(Set(reply?.keys.map { $0 } ?? []), ["kind", "status", "body"])
          completed.fulfill()
        },
        reject: { _, _, _ in
          XCTFail("Native failures must use the bounded transport envelope")
          completed.fulfill()
        }
      )
      wait(for: [completed], timeout: 5)
    }
    wait(for: [received], timeout: 5)
  }

  func testNoteQueryRejectsOtherOperationsAndMalformedEnvelopes() throws {
    let received = expectation(description: "invalid query must not dispatch")
    received.isInverted = true
    let server = try IdentityLoopbackServer { _, connection in
      received.fulfill()
      Self.send(connection)
    }
    defer { server.stop() }
    let bodies = [
      "not-json",
      #"{"path":"auth:currentReader","format":"convex_encoded_json","args":[{}]}"#,
      #"{"path":"articleMetadata:counts","format":"convex_encoded_json","args":[{}]}"#,
      #"{"path":"readerBootstrap:outline","format":"convex_encoded_json","args":[{"articleId":"synthetic-article"}]}"#,
      #"{"path":"userNotes:remove","format":"convex_encoded_json","args":[{}]}"#,
      #"{"path":"userNotes:listByArticle","format":"json","args":[{}]}"#,
      #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[]}"#,
      #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{},{}]}"#,
      #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":["private"]}"#,
    ]
    for body in bodies {
      let reply = run(server.origin, kind: .noteQuery, body: body)
      XCTAssertEqual(reply["code"] as? String, "invalid_request")
      XCTAssertEqual(Set(reply.keys), ["kind", "code"])
    }
    wait(for: [received], timeout: 0.2)
  }

  func testNoteQueryRequestCeilingCountsSerializedUTF8() throws {
    let prefix = #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{"noteId":""#
    let suffix = #""}]}"#
    let padding = IdentityTransportEngine.maxNoteQueryRequestBytes - prefix.utf8.count - suffix.utf8.count
    let body = prefix + String(repeating: "é", count: padding / 2)
      + String(repeating: "x", count: padding % 2) + suffix
    XCTAssertEqual(body.utf8.count, IdentityTransportEngine.maxNoteQueryRequestBytes)
    let received = expectation(description: "only the bounded query arrives")
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertTrue(request.hasSuffix(body))
      received.fulfill()
      Self.send(connection)
    }
    defer { server.stop() }
    XCTAssertEqual(run(server.origin, kind: .noteQuery, body: body + " ")["code"] as? String, "invalid_request")
    XCTAssertEqual(run(server.origin, kind: .noteQuery, body: body)["status"] as? Int, 200)
    wait(for: [received], timeout: 5)
  }

  func testNoteQueryBridgeCannotRaiseNativeResponseCeiling() {
    let module = LyridIdentityTransport()
    defer { module.invalidate() }
    for limit in [0, IdentityTransportEngine.maxNoteQueryResponseBytes + 1, Int.max] {
      let completed = expectation(description: "query limit refused")
      module.startNoteQuery(
        "query-ceiling-\(limit)", convexOrigin: "https://synthetic.invalid",
        authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
        body: #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{}]}"#,
        maxBytes: NSNumber(value: limit),
        resolve: { result in
          let reply = result as? [String: Any]
          XCTAssertEqual(reply?["code"] as? String, "invalid_request")
          XCTAssertNil(reply?["mayHaveDispatched"])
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

  func testPendingNoteQueryRefusesAnotherReadAndLeavesSevenSharedSlots() throws {
    let admitted = expectation(description: "one read and seven identity or mutation requests")
    admitted.expectedFulfillmentCount = 8
    let excessDispatched = expectation(description: "refused requests must not dispatch")
    excessDispatched.isInverted = true
    let excessBody = #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{"noteId":"excess-read"}]}"#
    let server = try IdentityLoopbackServer { request, _ in
      if request.hasSuffix(excessBody) { excessDispatched.fulfill() }
      else { admitted.fulfill() }
    }
    defer { server.stop() }
    let engine = IdentityTransportEngine()
    defer { engine.invalidate() }
    start(
      engine, origin: server.origin, kind: .noteQuery,
      body: #"{"path":"articleMetadata:headers","format":"convex_encoded_json","args":[{"articleIds":["synthetic-article"]}]}"#,
      maxBytes: IdentityTransportEngine.maxNoteQueryResponseBytes
    ) { reply in
      XCTAssertEqual(reply["code"] as? String, "cancelled")
    }
    let refused = expectation(description: "second read refused before dispatch")
    start(
      engine, origin: server.origin, kind: .noteQuery, body: excessBody,
      requestId: "excess-read", maxBytes: IdentityTransportEngine.maxNoteQueryResponseBytes
    ) { reply in
      XCTAssertEqual(reply["code"] as? String, "invalid_request")
      XCTAssertEqual(Set(reply.keys), ["kind", "code"])
      refused.fulfill()
    }
    for index in 0..<7 {
      start(
        engine, origin: server.origin,
        kind: index.isMultiple(of: 2) ? .identityQuery : .noteMutation,
        requestId: "shared-\(index)"
      ) { reply in
        XCTAssertEqual(reply["code"] as? String, "cancelled")
      }
    }
    wait(for: [admitted, refused], timeout: 5)
    XCTAssertEqual(engine.activeRequestCount, 8)
    for kind in [IdentityTransportEngine.RequestKind.identityQuery, .noteMutation] {
      let full = expectation(description: "total capacity remains eight")
      start(engine, origin: server.origin, kind: kind, requestId: "over-capacity") { reply in
        XCTAssertEqual(reply["code"] as? String, "invalid_request")
        if kind == .noteMutation { XCTAssertEqual(reply["mayHaveDispatched"] as? Bool, false) }
        full.fulfill()
      }
      wait(for: [full], timeout: 5)
    }
    wait(for: [excessDispatched], timeout: 0.2)
  }

  func testNoteQueryCapacityReturnsAfterCompletionAndCancellation() throws {
    for cancel in [false, true] {
      let received = expectation(description: "first read received")
      var count = 0
      let server = try IdentityLoopbackServer { _, connection in
        count += 1
        if count == 1 { received.fulfill() }
        if !cancel || count > 1 { Self.send(connection) }
      }
      defer { server.stop() }
      let engine = IdentityTransportEngine()
      defer { engine.invalidate() }
      let first = expectation(description: "first read settled")
      start(
        engine, origin: server.origin, kind: .noteQuery,
        body: #"{"path":"readerBootstrap:get","format":"convex_encoded_json","args":[{"articleId":"synthetic-article","unitIndex":2}]}"#
      ) { reply in
        if cancel { XCTAssertEqual(reply["code"] as? String, "cancelled") }
        else { XCTAssertEqual(reply["status"] as? Int, 200) }
        first.fulfill()
      }
      wait(for: [received], timeout: 5)
      if cancel { engine.cancelRequest(requestId: "identity-test") }
      wait(for: [first], timeout: 5)
      XCTAssertEqual(engine.activeRequestCount, 0)
      let next = expectation(description: "next read admitted")
      start(engine, origin: server.origin, kind: .noteQuery) { reply in
        XCTAssertEqual(reply["status"] as? Int, 200)
        next.fulfill()
      }
      wait(for: [next], timeout: 5)
      XCTAssertEqual(engine.activeRequestCount, 0)
    }
  }

  func testNoteQueryStreamingResponseCeilingAndCallerLimit() throws {
    let limit = IdentityTransportEngine.maxNoteQueryResponseBytes
    for chunked in [false, true] {
      for size in [limit, limit + 1] {
        let body = String(repeating: "é", count: size / 2) + String(repeating: "x", count: size % 2)
        let server = try IdentityLoopbackServer { _, connection in
          if chunked {
            let response = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
              + "\(String(size, radix: 16))\r\n\(body)\r\n0\r\n\r\n"
            Self.sendRaw(connection, Data(response.utf8))
          } else {
            Self.send(connection, body: body)
          }
        }
        let reply = run(server.origin, kind: .noteQuery, maxBytes: limit)
        defer { server.stop() }
        if size == limit {
          XCTAssertEqual(reply["body"] as? String, body)
          let smaller = run(server.origin, kind: .noteQuery, maxBytes: byteLimit)
          XCTAssertEqual(smaller["code"] as? String, "response_too_large")
          XCTAssertNil(smaller["body"])
        } else {
          XCTAssertEqual(reply["code"] as? String, "response_too_large")
          XCTAssertEqual(Set(reply.keys), ["kind", "code"])
        }
      }
    }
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
    let note = run(source.origin, kind: .noteMutation)
    XCTAssertEqual(note["status"] as? Int, 307)
    XCTAssertEqual(note["mayHaveDispatched"] as? Bool, true)
    XCTAssertEqual(run(source.origin, kind: .noteQuery)["status"] as? Int, 307)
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
      let note = run(server.origin, kind: .noteMutation)
      server.stop()
      XCTAssertEqual(result["code"] as? String, "response_too_large")
      XCTAssertNil(result["body"])
      XCTAssertEqual(note["code"] as? String, "response_too_large")
      XCTAssertEqual(note["mayHaveDispatched"] as? Bool, true)
      XCTAssertEqual(Set(note.keys), ["kind", "code", "mayHaveDispatched"])
    }
    let server = try IdentityLoopbackServer { _, connection in
      Self.send(connection, body: String(repeating: "é", count: 32_768))
    }
    defer { server.stop() }
    XCTAssertEqual((run(server.origin)["body"] as? String)?.utf8.count, byteLimit)
    XCTAssertEqual((run(server.origin, kind: .noteMutation)["body"] as? String)?.utf8.count, byteLimit)
  }

  func testHTTPFailureDoesNotBecomeBodySizeFailure() throws {
    let server = try IdentityLoopbackServer { _, connection in
      Self.sendRaw(connection, Data(
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 1000000000\r\n\r\n".utf8
      ))
    }
    defer { server.stop() }
    for kind in [IdentityTransportEngine.RequestKind.identityQuery, .noteQuery] {
      let result = run(server.origin, kind: kind)
      XCTAssertEqual(result["status"] as? Int, 403)
      XCTAssertEqual(result["body"] as? String, "")
      XCTAssertNil(result["code"])
    }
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

  func testNoteCancellationAndInvalidationReleaseTasks() throws {
    for (kind, cancel) in [
      (IdentityTransportEngine.RequestKind.noteMutation, true), (.noteMutation, false),
      (.noteQuery, true), (.noteQuery, false),
    ] {
      let received = expectation(description: "note request received")
      let closed = expectation(description: "connection closed")
      let settled = expectation(description: "note request cancelled")
      settled.assertForOverFulfill = true
      let server = try IdentityLoopbackServer { _, connection in
        received.fulfill()
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, complete, error in
          XCTAssertTrue(complete || error != nil)
          closed.fulfill()
        }
      }
      defer { server.stop() }
      let engine = IdentityTransportEngine()
      start(engine, origin: server.origin, kind: kind) { reply in
        XCTAssertEqual(reply["code"] as? String, "cancelled")
        if kind == .noteMutation {
          XCTAssertEqual(reply["mayHaveDispatched"] as? Bool, true)
          XCTAssertEqual(Set(reply.keys), ["kind", "code", "mayHaveDispatched"])
        } else {
          XCTAssertEqual(Set(reply.keys), ["kind", "code"])
        }
        settled.fulfill()
      }
      wait(for: [received], timeout: 5)
      if cancel { engine.cancelRequest(requestId: "identity-test") }
      else { engine.invalidate() }
      wait(for: [settled, closed], timeout: 5)
      XCTAssertEqual(engine.activeRequestCount, 0)
      engine.invalidate()
    }
  }

  func testNoteDroppedReplyDoesNotRetry() throws {
    for kind in [IdentityTransportEngine.RequestKind.noteMutation, .noteQuery] {
      let received = expectation(description: "one note request attempt")
      received.assertForOverFulfill = true
      let server = try IdentityLoopbackServer { _, connection in
        received.fulfill()
        connection.cancel()
      }
      defer { server.stop() }
      let reply = run(server.origin, kind: kind)
      XCTAssertEqual(reply["code"] as? String, "network")
      if kind == .noteMutation {
        XCTAssertEqual(reply["mayHaveDispatched"] as? Bool, true)
        XCTAssertEqual(Set(reply.keys), ["kind", "code", "mayHaveDispatched"])
      } else {
        XCTAssertEqual(Set(reply.keys), ["kind", "code"])
      }
      wait(for: [received], timeout: 5)
    }
  }

  func testNoAmbientCookiesCredentialsOrCacheAndPreserves401Challenge() throws {
    let hit = expectation(description: "uncached requests")
    hit.expectedFulfillmentCount = 9
    var hits = 0
    let server = try IdentityLoopbackServer { request, connection in
      XCTAssertFalse(request.lowercased().contains("\r\ncookie:"))
      XCTAssertTrue(request.lowercased().contains("authorization: bearer synthetic-jwt\r\n"))
      hit.fulfill()
      hits += 1
      Self.send(
        connection, status: hits % 3 == 0 ? "401 Unauthorized" : "200 OK",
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
    for _ in 0..<2 { XCTAssertEqual(run(server.origin, kind: .noteMutation)["status"] as? Int, 200) }
    XCTAssertEqual(run(server.origin, kind: .noteMutation)["status"] as? Int, 401)
    for _ in 0..<2 { XCTAssertEqual(run(server.origin, kind: .noteQuery)["status"] as? Int, 200) }
    XCTAssertEqual(run(server.origin, kind: .noteQuery)["status"] as? Int, 401)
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
    kind: IdentityTransportEngine.RequestKind = .identityQuery, body: String? = nil,
    requestId: String = "identity-test",
    maxBytes: Int = IdentityTransportEngine.maxResponseBytes,
    completion: @escaping ([String: Any]) -> Void
  ) {
    let defaultBody: String
    switch kind {
    case .identityQuery:
      defaultBody = #"{"path":"auth:currentReader","args":[{}]}"#
    case .noteMutation:
      defaultBody = #"{"path":"userNotes:remove","format":"convex_encoded_json","args":[{"noteId":"synthetic-note"}]}"#
    case .noteQuery:
      defaultBody = #"{"path":"userNotes:getBody","format":"convex_encoded_json","args":[{"noteId":"synthetic-note"}]}"#
    }
    engine.startRequest(
      requestId: requestId, convexOrigin: origin,
      authorization: "Bearer synthetic-jwt", clientVersion: "npm-1.46.0",
      body: body ?? defaultBody,
      maxBytes: maxBytes, kind: kind, completion: completion
    )
  }

  private func run(
    _ origin: String, kind: IdentityTransportEngine.RequestKind = .identityQuery,
    body: String? = nil, maxBytes: Int = IdentityTransportEngine.maxResponseBytes
  ) -> [String: Any] {
    let completed = expectation(description: "identity response")
    let engine = IdentityTransportEngine()
    var result: [String: Any] = [:]
    start(engine, origin: origin, kind: kind, body: body, maxBytes: maxBytes) {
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
