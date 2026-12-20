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
    let target = server
    let page = browser
    if let door {
      let result = try await door(path, body, headers)
      guard server == target, page === browser else { throw ReaderError.login }
      return result
    }
    try await arrive(page, at: target)
    let script = """
      if (location.origin !== expectedOrigin) throw Error('Not connected');
      const response = await fetch('/api/auth' + path, {
        method: posting ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: posting ? {'content-type': 'application/json', ...headers} : headers,
        body: posting ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)});
      return {status: String(response.status), body: await response.text()};
      """
    do {
      let value = try await page.callAsyncJavaScript(
        script,
        arguments: [
          "path": path, "posting": body != nil, "body": body ?? [:], "headers": headers,
          "expectedOrigin": target.origin,
        ], in: nil, contentWorld: .page)
      guard server == target, page === browser,
        let reply = value as? [String: String], let status = reply["status"].flatMap(Int.init)
      else { throw ReaderError.unreachable }
      return DoorReply(status: status, body: Data((reply["body"] ?? "").utf8))
    } catch { throw ReaderError.unreachable }
  }

  func requestAccess(email: String, name: String, note: String) async throws -> String {
    let target = server
    let page = browser
    try await arrive(page, at: target)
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
        try await page.callAsyncJavaScript(
          script, arguments: ["details": details, "expectedOrigin": target.origin],
          in: nil, contentWorld: .page)
        as? [String: String] ?? [:]
    } catch { throw ReaderError.unreachable }
    guard server == target, page === browser else { throw ReaderError.login }
    if let reason = reply["refusal"] { throw Refusal(reason: reason) }
    guard let message = reply["value"] else { throw ReaderError.unreachable }
    return message
  }

  func admit() async -> Admission {
    guard door == nil else { return owner == nil ? .waiting : .welcome }
    let page = browser
    connect()
    for _ in 0..<100 {
      if Task.isCancelled { return .waiting }
      try? await Task.sleep(for: .milliseconds(200))
      guard browser === page else { return .waiting }
      if owner != nil { return .welcome }
      let refused = try? await page.evaluateJavaScript("window.marginaliaRefused === true")
      if refused as? Bool == true { return .refused }
    }
    return .waiting
  }

  func signOut() async throws {
    let _: Acknowledgement = try await auth("/sign-out", [:])
    connected(nil, leaving: true)
    connect()
  }

  private func arrive(_ page: WKWebView, at target: ReaderServer) async throws {
    guard !leavingOnDevice else { throw ReaderError.login }
    if !loading, failed || page.url == nil { connect() }
    for _ in 0..<150 {
      try Task.checkCancellation()
      guard server == target, page === browser else { throw ReaderError.login }
      if missingBridge { throw ServerCheck.missing }
      if failed { throw ReaderError.unreachable }
      if !loading, await ServerCheck.ready(page, for: target) {
        try Task.checkCancellation()
        guard server == target, page === browser else { throw ReaderError.login }
        return
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    if !loading { throw ServerCheck.missing }
    throw ReaderError.unreachable
  }
}
