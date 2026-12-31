import Foundation

public enum AuthTransportFailure: String, Error {
  case invalidRequest = "invalid_request"
  case network = "network"
  case cancelled = "cancelled"
  case storage = "storage"
  case responseTooLarge = "response_too_large"
}

public struct PrivateAuthResponse: Sendable {
  public let status: Int
  public let url: String
  public let headers: [String: String]
  public let body: Data
}

public actor AuthTransportEngine {
  public static let maxBytes = 65_536
  private struct Container {
    let authBase: String
    let cookies: PrivateSessionCookieStore
    var tail: Task<Void, Never>
    var requests: [String: Task<PrivateAuthResponse, Error>] = [:]
  }

  private var containers: [String: Container] = [:]
  private var invalidated = false
  private let protocolClasses: [AnyClass]
  private var runningRequests: Set<String> = []

  public init(protocolClasses: [AnyClass] = []) {
    self.protocolClasses = protocolClasses
  }

  public static func validatedURL(
    serverOrigin: String, authBase: String, url: String, method: String
  ) -> URL? {
    guard let origin = URLComponents(string: serverOrigin),
      origin.scheme == "https", origin.host != nil, origin.port != 0,
      origin.user == nil, origin.password == nil,
      origin.query == nil, origin.fragment == nil,
      origin.percentEncodedPath.isEmpty,
      let base = URLComponents(string: authBase),
      base.scheme == origin.scheme, base.host == origin.host,
      (base.port ?? 443) == (origin.port ?? 443),
      base.user == nil, base.password == nil, base.query == nil, base.fragment == nil,
      base.percentEncodedPath.hasPrefix("/"),
      !base.percentEncodedPath.hasSuffix("/"),
      !base.percentEncodedPath.contains("%"), !base.percentEncodedPath.contains("\\"),
      !base.percentEncodedPath.contains("//"),
      !base.percentEncodedPath.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
    else { return nil }
    let paths = [
      "/sign-in/email": "POST",
      "/two-factor/verify-totp": "POST",
      "/two-factor/verify-backup-code": "POST",
      "/ios-handoff/redeem": "POST",
      "/get-session": "GET",
      "/convex/token": "GET",
      "/sign-out": "POST",
    ]
    guard paths.contains(where: { url == authBase + $0.key && method == $0.value }),
      let target = URL(string: url), target.absoluteString == url
    else { return nil }
    return target
  }

  public func send(
    requestId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?
  ) async throws -> PrivateAuthResponse {
    try Task.checkCancellation()
    guard !invalidated, !requestId.isEmpty, !sessionHandle.isEmpty,
      let target = Self.validatedURL(
        serverOrigin: serverOrigin, authBase: authBase, url: url, method: method
      ),
      (body?.utf8.count ?? 0) <= Self.maxBytes,
      (method == "GET") == (body == nil),
      let origin = URL(string: serverOrigin)
    else { throw AuthTransportFailure.invalidRequest }
    let key = serverOrigin + "\n" + sessionHandle
    var container = try openContainer(
      key: key, origin: origin, sessionHandle: sessionHandle, authBase: authBase
    )
    guard container.requests[requestId] == nil, container.requests.count < 8
    else { throw AuthTransportFailure.invalidRequest }
    let predecessor = container.tail
    let cookies = container.cookies
    let protocolClasses = protocolClasses
    let operation = Task<PrivateAuthResponse, Error> {
      await predecessor.value
      try Task.checkCancellation()
      self.runningRequests.insert(key + "\n" + requestId)
      var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
      request.httpMethod = method
      request.httpBody = body?.data(using: .utf8)
      request.httpShouldHandleCookies = false
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
      request.setValue(serverOrigin, forHTTPHeaderField: "Origin")
      if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
      let saved: [HTTPCookie]
      do { saved = try await cookies.cookies(for: target, now: Date()) }
      catch { throw AuthTransportFailure.storage }
      try Task.checkCancellation()
      for (name, value) in HTTPCookie.requestHeaderFields(with: saved) {
        request.setValue(value, forHTTPHeaderField: name)
      }
      let exchange = AuthURLSessionExchange(protocolClasses: protocolClasses)
      let (response, bytes) = try await exchange.run(request)
      try Task.checkCancellation()
      guard response.url == target else { throw AuthTransportFailure.invalidRequest }
      if !(300..<400).contains(response.statusCode) {
        var fields: [String: String] = [:]
        for (key, value) in response.allHeaderFields {
          if let name = key as? String, let text = value as? String { fields[name] = text }
        }
        let received = HTTPCookie.cookies(withResponseHeaderFields: fields, for: target)
        do { try await cookies.receive(received, from: target, now: Date()) }
        catch { throw AuthTransportFailure.storage }
      }
      try Task.checkCancellation()
      var headers: [String: String] = [:]
      for name in ["Content-Type", "Content-Length"] {
        if let value = response.value(forHTTPHeaderField: name) {
          headers[name.lowercased()] = value
        }
      }
      return PrivateAuthResponse(
        status: response.statusCode, url: target.absoluteString, headers: headers, body: bytes
      )
    }
    container.requests[requestId] = operation
    container.tail = Task { _ = await operation.result }
    containers[key] = container
    defer {
      containers[key]?.requests.removeValue(forKey: requestId)
      runningRequests.remove(key + "\n" + requestId)
    }
    return try await withTaskCancellationHandler {
      try await operation.value
    } onCancel: {
      operation.cancel()
    }
  }

  public func cancel(requestId: String) async {
    var pending: [Task<PrivateAuthResponse, Error>] = []
    for (key, container) in containers {
      guard let operation = container.requests[requestId] else { continue }
      operation.cancel()
      if runningRequests.contains(key + "\n" + requestId) { pending.append(operation) }
    }
    for operation in pending { _ = await operation.result }
  }

  public func clearCredentials(
    serverOrigin: String, sessionHandle: String, authBase: String
  ) async throws {
    guard !invalidated, !sessionHandle.isEmpty,
      Self.validatedURL(
        serverOrigin: serverOrigin, authBase: authBase,
        url: authBase + "/get-session", method: "GET"
      ) != nil, let origin = URL(string: serverOrigin)
    else { throw AuthTransportFailure.invalidRequest }
    let key = serverOrigin + "\n" + sessionHandle
    var container = try openContainer(
      key: key, origin: origin, sessionHandle: sessionHandle, authBase: authBase
    )
    for operation in container.requests.values { operation.cancel() }
    let predecessor = container.tail
    let cookies = container.cookies
    let clearing = Task {
      await predecessor.value
      do { try await cookies.clear() }
      catch { throw AuthTransportFailure.storage }
    }
    container.tail = Task { _ = await clearing.result }
    containers[key] = container
    try await clearing.value
  }

  private func openContainer(
    key: String, origin: URL, sessionHandle: String, authBase: String
  ) throws -> Container {
    if let existing = containers[key] {
      guard existing.authBase == authBase else { throw AuthTransportFailure.invalidRequest }
      return existing
    }
    do {
      let container = Container(
        authBase: authBase,
        cookies: try PrivateSessionCookieStore(
          serverOrigin: origin, sessionHandle: sessionHandle, authOrigin: origin
        ), tail: Task {}
      )
      containers[key] = container
      return container
    } catch { throw AuthTransportFailure.storage }
  }

  public func invalidate() async {
    invalidated = true
    let pending = containers.values.flatMap { $0.requests.values }
    for operation in pending { operation.cancel() }
    for operation in pending { _ = await operation.result }
    for container in containers.values { await container.tail.value }
    containers.removeAll()
  }
}
