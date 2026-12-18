import Foundation
import WebKit

struct DoorReply: Equatable {
  let status: Int
  let body: Data
}

struct DoorFailure: Error, Equatable {
  private struct Reason: Decodable {
    let code: String?
    let message: String?
  }

  let status: Int
  let code: String?
  let message: String?

  init(_ reply: DoorReply) {
    status = reply.status
    let reason = try? JSONDecoder().decode(Reason.self, from: reply.body)
    code = reason?.code
    message = reason?.message
  }

  var limited: Bool { status == 429 || code == "TOO_MANY_REQUESTS" }
  var stale: Bool { code == "SESSION_NOT_FRESH" }
}

extension AccountReader {
  enum Admission { case welcome, refused, waiting }

  func auth<T: Decodable>(
    _ path: String, _ body: [String: Any]? = nil, headers: [String: String] = [:]
  ) async throws -> T {
    let reply = try await knock(path, body, headers)
    guard 200..<300 ~= reply.status else { throw DoorFailure(reply) }
    guard let answer = try? JSONDecoder().decode(T.self, from: reply.body) else {
      throw ReaderError.service
    }
    return answer
  }

  private func knock(_ path: String, _ body: [String: Any]?, _ headers: [String: String])
    async throws -> DoorReply
  {
    if let door { return try await door(path, body, headers) }
    try await arrive()
    let script = """
      if (location.origin !== expectedOrigin) throw Error('Not connected');
      const response = await fetch('/api/auth' + path, {
        method: posting ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: posting ? {'content-type': 'application/json', ...headers} : headers,
        body: posting ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)});
      return {status: String(response.status), body: await response.text()};
      """
    do {
      let value = try await browser.callAsyncJavaScript(
        script,
        arguments: [
          "path": path, "posting": body != nil, "body": body ?? [:], "headers": headers,
          "expectedOrigin": server.origin,
        ], in: nil, contentWorld: .page)
      guard let reply = value as? [String: String], let status = reply["status"].flatMap(Int.init)
      else { throw ReaderError.unreachable }
      return DoorReply(status: status, body: Data((reply["body"] ?? "").utf8))
    } catch { throw ReaderError.unreachable }
  }

  func requestAccess(email: String, name: String, note: String) async throws -> String {
    try await arrive()
    var details = ["email": email, "name": name]
    if !note.isEmpty { details["note"] = note }
    let script = """
      if (location.origin !== expectedOrigin) throw Error('Not connected');
      for (let i = 0; i < 40 && !window.marginaliaGuest; i++) await new Promise(done => setTimeout(done, 200));
      try { return {value: (await window.marginaliaGuest(details)).message}; }
      catch (error) { if (typeof error?.data === 'string') return {refusal: error.data}; throw error; }
      """
    let reply: [String: String]
    do {
      reply =
        try await browser.callAsyncJavaScript(
          script, arguments: ["details": details, "expectedOrigin": server.origin],
          in: nil, contentWorld: .page)
        as? [String: String] ?? [:]
    } catch { throw ReaderError.unreachable }
    if let reason = reply["refusal"] { throw Refusal(reason: reason) }
    guard let message = reply["value"] else { throw ReaderError.unreachable }
    return message
  }

  func admit() async -> Admission {
    guard door == nil else { return owner == nil ? .waiting : .welcome }
    connect()
    for _ in 0..<100 {
      if Task.isCancelled { return .waiting }
      try? await Task.sleep(for: .milliseconds(200))
      if owner != nil { return .welcome }
      let refused = try? await browser.evaluateJavaScript("window.marginaliaRefused === true")
      if refused as? Bool == true { return .refused }
    }
    return .waiting
  }

  func signOut() async throws {
    let _: Acknowledgement = try await auth("/sign-out", [:])
    connected(nil, leaving: true)
    connect()
  }

  private func arrive() async throws {
    if browser.url.map(server.contains) == true && !loading && !failed { return }
    if !loading { connect() }
    for _ in 0..<150 {
      try await Task.sleep(for: .milliseconds(100))
      if missingBridge {
        throw Refusal(reason: "This address doesn’t serve /ios. Check the address or update your Marginalia web app.")
      }
      if failed { throw ReaderError.unreachable }
      if !loading { return }
    }
    throw ReaderError.unreachable
  }
}
