import Network
import XCTest

@testable import Marginalia

@MainActor final class ChatGPTPlanTests: XCTestCase {
  func testTheCallbackAnswersOnlyTheSignInPath() {
    let reply = ChatGPTCallback.reply(
      to: "GET /auth/callback?code=a%2Bb&state=s&client_id=c HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
    XCTAssertTrue(reply.hasPrefix("HTTP/1.1 302 Found\r\n"))
    XCTAssertTrue(
      reply.contains(
        "\r\nLocation: marginalia-chatgpt://callback?code=a%2Bb&state=s&client_id=c\r\n"))
    XCTAssertTrue(reply.contains("Cache-Control: no-store"))
    for request in [
      "GET /favicon.ico HTTP/1.1\r\n", "GET /auth/callback HTTP/1.1\r\n",
      "POST /auth/callback?code=a HTTP/1.1\r\n", "GET /auth/callbacks?code=a HTTP/1.1\r\n", "",
    ] { XCTAssertTrue(ChatGPTCallback.reply(to: request).hasPrefix("HTTP/1.1 404")) }
  }

  func testTheAnswerReachesTheServerAsItCame() throws {
    let url = try XCTUnwrap(
      URL(string: "marginalia-chatgpt://callback?code=a%2Bb&state=s&client_id=c&scope=openid"))
    let sent = try ChatGPTCallback.completion(url) as? [String: String]
    XCTAssertEqual(sent, ["code": "a+b", "state": "s", "clientId": "c"])
    let denied = try XCTUnwrap(
      URL(string: "marginalia-chatgpt://callback?error=access_denied&state=s"))
    XCTAssertEqual(
      try ChatGPTCallback.completion(denied) as? [String: String],
      ["error": "access_denied", "state": "s"])
    XCTAssertThrowsError(
      try ChatGPTCallback.completion(URL(string: "marginalia-chatgpt://callback?code=a")!))
    XCTAssertThrowsError(
      try ChatGPTCallback.completion(URL(string: "marginalia://callback?state=s")!))
  }

  func testListensOnLoopbackAndHandsTheBrowserBack() async throws {
    let callback = ChatGPTCallback()
    defer { callback.close() }
    let url = try await callback.open()
    XCTAssertEqual(url.host, "127.0.0.1")
    XCTAssertEqual(url.path, "/auth/callback")
    let port = try XCTUnwrap(url.port.flatMap { NWEndpoint.Port(rawValue: UInt16($0)) })
    XCTAssertGreaterThanOrEqual(port.rawValue, 1024)
    let reply = await exchange(
      port, ["GET /auth/callback?code=one", "&state=two HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"])
    XCTAssertTrue(reply.contains("Location: marginalia-chatgpt://callback?code=one&state=two\r\n"))
  }

  private func exchange(_ port: NWEndpoint.Port, _ parts: [String]) async -> String {
    let connection = NWConnection(host: .ipv4(.loopback), port: port, using: .tcp)
    connection.start(queue: .main)
    defer { connection.cancel() }
    for part in parts {
      await withCheckedContinuation { done in
        connection.send(
          content: Data(part.utf8), completion: .contentProcessed { _ in done.resume() })
      }
      try? await Task.sleep(for: .milliseconds(50))
    }
    return await withCheckedContinuation { done in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in
        done.resume(returning: String(decoding: data ?? Data(), as: UTF8.self))
      }
    }
  }

  func testReadsTheConnectionAndItsLimit() throws {
    let json = """
      {"signIn":"app","connection":{"email":"plan@example.com","status":"connected","message":null,
      "limit":{"message":"Limit reached.","until":2000000},"models":4,"connectedAt":1}}
      """
    let plan = try JSONDecoder().decode(ChatGPTPlan.self, from: Data(json.utf8))
    XCTAssertEqual(plan.signIn, "app")
    let limit = try XCTUnwrap(plan.connection?.limit)
    XCTAssertTrue(limit.reached(Date(timeIntervalSince1970: 1999)))
    XCTAssertFalse(limit.reached(Date(timeIntervalSince1970: 2001)))
    let empty = try JSONDecoder().decode(ChatGPTPlan?.self, from: Data("null".utf8))
    XCTAssertNil(empty)
  }

  func testExplainsEveryUnfinishedSignIn() {
    XCTAssertNil(ChatGPTPlan.problem("connected"))
    let known = [
      "plan_disabled", "denied", "different_account", "expired", "unavailable", "failed",
    ]
    XCTAssertEqual(Set(known.compactMap(ChatGPTPlan.problem)).count, known.count)
  }
}
