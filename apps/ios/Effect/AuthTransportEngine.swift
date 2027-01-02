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
  private static let maxPendingRequests = 8
  private static let maxStagedAttempts = 8
  private static let maxTotalStagedAttempts = 32
  private static let maxIdentifierBytes = 256

  private struct StagedAttempt {
    var jar: StagedCookieJar
    var tail: Task<Void, Never>
    var requests: [String: Task<PrivateAuthResponse, Error>] = [:]
    var commitTask: Task<Void, Error>?
  }

  private struct Container {
    let authBase: String
    let cookies: any PrivateSessionCookieStorage
    var tail: Task<Void, Never>
    var hasLiveStore = false
    var requests: [String: Task<PrivateAuthResponse, Error>] = [:]
    var stagedAttempts: [String: StagedAttempt] = [:]

    func hasRequest(_ requestId: String) -> Bool {
      requests[requestId] != nil
        || stagedAttempts.values.contains { $0.requests[requestId] != nil }
    }
  }

  private var containers: [String: Container] = [:]
  private var invalidated = false
  private let protocolClasses: [AnyClass]
  private let keychain: any PrivateSessionKeychainClient
  private let mirrorKeychain: (any PrivateSessionKeychainClient)?
  private let cookieStoreFactory: (@Sendable (URL, String) throws -> any PrivateSessionCookieStorage)?
  private var runningRequests: Set<String> = []

  public init(
    protocolClasses: [AnyClass] = [],
    keychain: any PrivateSessionKeychainClient = SecurityPrivateSessionKeychainClient(),
    mirrorKeychain: (any PrivateSessionKeychainClient)? = nil,
    cookieStoreFactory: (@Sendable (URL, String) throws -> any PrivateSessionCookieStorage)? = nil
  ) {
    self.protocolClasses = protocolClasses
    self.keychain = keychain
    self.mirrorKeychain = mirrorKeychain
    self.cookieStoreFactory = cookieStoreFactory
  }

  public static func validatedURL(
    serverOrigin: String, authBase: String, url: String, method: String, staged: Bool = false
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
    guard paths.contains(where: {
      (!staged || $0.key != "/sign-out") && url == authBase + $0.key && method == $0.value
    }),
      let target = URL(string: url), target.absoluteString == url
    else { return nil }
    return target
  }

  public func beginStagedAttempt(
    serverOrigin: String, sessionHandle: String, authBase: String
  ) async throws -> String {
    if Task.isCancelled { throw AuthTransportFailure.cancelled }
    guard !invalidated, !sessionHandle.isEmpty,
      !sessionHandle.contains("\n"), sessionHandle.utf8.count <= Self.maxIdentifierBytes,
      serverOrigin.utf8.count <= 2048, authBase.utf8.count <= 2048,
      Self.validatedURL(
        serverOrigin: serverOrigin, authBase: authBase,
        url: authBase + "/get-session", method: "GET"
      ) != nil,
      let origin = URL(string: serverOrigin)
    else { throw AuthTransportFailure.invalidRequest }
    let totalStaged = containers.values.reduce(0) { $0 + $1.stagedAttempts.count }
    guard totalStaged < Self.maxTotalStagedAttempts else {
      throw AuthTransportFailure.invalidRequest
    }
    let key = serverOrigin + "\n" + sessionHandle
    var container = try resolveContainer(
      key: key, origin: origin, sessionHandle: sessionHandle, authBase: authBase
    )
    guard container.stagedAttempts.count < Self.maxStagedAttempts else {
      throw AuthTransportFailure.invalidRequest
    }
    let jar: StagedCookieJar
    do { jar = try StagedCookieJar(authOrigin: origin) }
    catch { throw AuthTransportFailure.invalidRequest }
    let attemptId = UUID().uuidString
    if Task.isCancelled { throw AuthTransportFailure.cancelled }
    container.stagedAttempts[attemptId] = StagedAttempt(jar: jar, tail: Task {})
    containers[key] = container
    return attemptId
  }

  public func send(
    requestId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?
  ) async throws -> PrivateAuthResponse {
    try await performSend(
      requestId: requestId, attemptId: nil, serverOrigin: serverOrigin,
      sessionHandle: sessionHandle, authBase: authBase, url: url, method: method, body: body
    )
  }

  public func sendStaged(
    requestId: String, attemptId: String, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?
  ) async throws -> PrivateAuthResponse {
    guard !attemptId.isEmpty, attemptId.utf8.count <= Self.maxIdentifierBytes,
      requestId.utf8.count <= Self.maxIdentifierBytes,
      !sessionHandle.contains("\n"), sessionHandle.utf8.count <= Self.maxIdentifierBytes,
      serverOrigin.utf8.count <= 2048, authBase.utf8.count <= 2048
    else { throw AuthTransportFailure.invalidRequest }
    return try await performSend(
      requestId: requestId, attemptId: attemptId, serverOrigin: serverOrigin,
      sessionHandle: sessionHandle, authBase: authBase, url: url, method: method, body: body
    )
  }

  private func performSend(
    requestId: String, attemptId: String?, serverOrigin: String, sessionHandle: String,
    authBase: String, url: String, method: String, body: String?
  ) async throws -> PrivateAuthResponse {
    if Task.isCancelled { throw AuthTransportFailure.cancelled }
    let staged = attemptId != nil
    guard !invalidated, !requestId.isEmpty, !sessionHandle.isEmpty,
      let target = Self.validatedURL(
        serverOrigin: serverOrigin, authBase: authBase, url: url, method: method, staged: staged
      ),
      (body?.utf8.count ?? 0) <= Self.maxBytes,
      (method == "GET") == (body == nil),
      let origin = URL(string: serverOrigin)
    else { throw AuthTransportFailure.invalidRequest }
    let key = serverOrigin + "\n" + sessionHandle
    var container: Container
    let predecessor: Task<Void, Never>
    var stagedAttempt: StagedAttempt?
    if let attemptId {
      guard let existingContainer = containers[key],
        existingContainer.authBase == authBase,
        !existingContainer.hasRequest(requestId),
        let existing = existingContainer.stagedAttempts[attemptId],
        existing.commitTask == nil,
        existing.requests.count < Self.maxPendingRequests
      else { throw AuthTransportFailure.invalidRequest }
      container = existingContainer
      stagedAttempt = existing
      predecessor = existing.tail
    } else {
      container = try resolveContainer(
        key: key, origin: origin, sessionHandle: sessionHandle, authBase: authBase
      )
      guard !container.hasRequest(requestId),
        container.requests.count < Self.maxPendingRequests
      else { throw AuthTransportFailure.invalidRequest }
      container.hasLiveStore = true
      predecessor = container.tail
    }

    let cookies = container.cookies
    let protocolClasses = protocolClasses
    let operation = Task<PrivateAuthResponse, Error> {
      await predecessor.value
      if Task.isCancelled { throw AuthTransportFailure.cancelled }
      if let attemptId {
        guard !self.invalidated,
          self.containers[key]?.stagedAttempts[attemptId] != nil
        else { throw AuthTransportFailure.cancelled }
      }
      self.runningRequests.insert(key + "\n" + requestId)
      defer { self.runningRequests.remove(key + "\n" + requestId) }
      var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
      request.httpMethod = method
      request.httpBody = body?.data(using: .utf8)
      request.httpShouldHandleCookies = false
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
      request.setValue(serverOrigin, forHTTPHeaderField: "Origin")
      if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
      let saved: [HTTPCookie]
      if let attemptId {
        do {
          saved = try self.containers[key]?.stagedAttempts[attemptId]?.jar.cookies(
            for: target, now: Date()
          ) ?? []
        } catch { throw AuthTransportFailure.invalidRequest }
      } else {
        do { saved = try await cookies.cookies(for: target, now: Date()) }
        catch { throw AuthTransportFailure.storage }
      }
      if Task.isCancelled { throw AuthTransportFailure.cancelled }
      for (name, value) in HTTPCookie.requestHeaderFields(with: saved) {
        request.setValue(value, forHTTPHeaderField: name)
      }
      let exchange = AuthURLSessionExchange(protocolClasses: protocolClasses)
      let (response, bytes) = try await exchange.run(request)
      if Task.isCancelled { throw AuthTransportFailure.cancelled }
      if let attemptId {
        guard !self.invalidated,
          self.containers[key]?.stagedAttempts[attemptId] != nil
        else { throw AuthTransportFailure.cancelled }
      }
      guard response.url == target else { throw AuthTransportFailure.invalidRequest }
      var updatedJar: StagedCookieJar?
      if !(300..<400).contains(response.statusCode) {
        var fields: [String: String] = [:]
        for (fieldKey, value) in response.allHeaderFields {
          if let name = fieldKey as? String, let text = value as? String { fields[name] = text }
        }
        let received = HTTPCookie.cookies(withResponseHeaderFields: fields, for: target)
        if let attemptId {
          guard var jar = self.containers[key]?.stagedAttempts[attemptId]?.jar else {
            throw AuthTransportFailure.cancelled
          }
          do {
            try jar.receive(received, from: target, now: Date())
          } catch PrivateSessionCookieStore.StorageError.limitExceeded {
            throw AuthTransportFailure.responseTooLarge
          } catch { throw AuthTransportFailure.invalidRequest }
          updatedJar = jar
        } else {
          do { try await cookies.receive(received, from: target, now: Date()) }
          catch { throw AuthTransportFailure.storage }
        }
      }
      var headers: [String: String] = [:]
      for name in ["Content-Type", "Content-Length"] {
        if let value = response.value(forHTTPHeaderField: name) {
          headers[name.lowercased()] = value
        }
      }
      if Task.isCancelled { throw AuthTransportFailure.cancelled }
      if let attemptId, let updatedJar {
        self.containers[key]?.stagedAttempts[attemptId]?.jar = updatedJar
      }
      return PrivateAuthResponse(
        status: response.statusCode, url: target.absoluteString, headers: headers, body: bytes
      )
    }

    if let attemptId, var attempt = stagedAttempt {
      attempt.requests[requestId] = operation
      attempt.tail = Task { _ = await operation.result }
      container.stagedAttempts[attemptId] = attempt
    } else {
      container.requests[requestId] = operation
      container.tail = Task { _ = await operation.result }
    }
    containers[key] = container
    defer {
      if let attemptId {
        containers[key]?.stagedAttempts[attemptId]?.requests.removeValue(forKey: requestId)
      } else {
        containers[key]?.requests.removeValue(forKey: requestId)
      }
    }
    return try await withTaskCancellationHandler {
      try await operation.value
    } onCancel: {
      operation.cancel()
    }
  }

  public func commitStagedCredentials(
    attemptId: String, serverOrigin: String, sessionHandle: String, authBase: String
  ) async throws {
    if Task.isCancelled { throw AuthTransportFailure.cancelled }
    guard !invalidated, !attemptId.isEmpty, !sessionHandle.isEmpty else {
      throw AuthTransportFailure.invalidRequest
    }
    let key = serverOrigin + "\n" + sessionHandle
    guard var container = containers[key],
      container.authBase == authBase,
      var attempt = container.stagedAttempts[attemptId],
      attempt.commitTask == nil
    else { throw AuthTransportFailure.invalidRequest }
    let attemptTail = attempt.tail
    let containerTail = container.tail
    let cookies = container.cookies
    let commit = Task<Void, Error> {
      await attemptTail.value
      await containerTail.value
      defer {
        self.containers[key]?.stagedAttempts.removeValue(forKey: attemptId)
        self.pruneContainerIfIdle(key)
      }
      if Task.isCancelled { throw AuthTransportFailure.cancelled }
      guard !self.invalidated,
        let live = self.containers[key]?.stagedAttempts[attemptId]
      else { throw AuthTransportFailure.cancelled }
      let jar = live.jar
      do { try await cookies.replace(with: jar, now: Date()) }
      catch PrivateSessionCookieStore.StorageError.cancelled {
        throw AuthTransportFailure.cancelled
      } catch { throw AuthTransportFailure.storage }
      self.containers[key]?.hasLiveStore = true
    }
    attempt.commitTask = commit
    container.stagedAttempts[attemptId] = attempt
    container.tail = Task { _ = await commit.result }
    containers[key] = container
    return try await withTaskCancellationHandler {
      try await commit.value
    } onCancel: {
      commit.cancel()
    }
  }

  public func discardStagedCredentials(
    attemptId: String?, serverOrigin: String, sessionHandle: String, authBase: String
  ) async {
    guard !serverOrigin.isEmpty, !sessionHandle.isEmpty,
      sessionHandle.utf8.count <= Self.maxIdentifierBytes,
      serverOrigin.utf8.count <= 2048, authBase.utf8.count <= 2048
    else { return }
    let key = serverOrigin + "\n" + sessionHandle
    guard var container = containers[key], container.authBase == authBase else { return }
    if let attemptId, attemptId.isEmpty || attemptId.utf8.count > Self.maxIdentifierBytes {
      return
    }
    var pending: [Task<PrivateAuthResponse, Error>] = []
    var commits: [Task<Void, Error>] = []
    for (id, attempt) in container.stagedAttempts where attemptId == nil || id == attemptId {
      pending.append(contentsOf: cancelStagedAttempt(attempt, containerKey: key))
      if let commit = attempt.commitTask {
        commits.append(commit)
      } else {
        container.stagedAttempts.removeValue(forKey: id)
      }
    }
    containers[key] = container
    for operation in pending { _ = await operation.result }
    for commit in commits { _ = await commit.result }
    pruneContainerIfIdle(key)
  }

  public func cancel(requestId: String) async {
    var pending: [Task<PrivateAuthResponse, Error>] = []
    for (key, container) in containers {
      if let operation = container.requests[requestId] {
        operation.cancel()
        if runningRequests.contains(key + "\n" + requestId) { pending.append(operation) }
      }
      for attempt in container.stagedAttempts.values {
        guard let operation = attempt.requests[requestId] else { continue }
        operation.cancel()
        if runningRequests.contains(key + "\n" + requestId) { pending.append(operation) }
      }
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
    var container = try resolveContainer(
      key: key, origin: origin, sessionHandle: sessionHandle, authBase: authBase
    )
    container.hasLiveStore = true
    for operation in container.requests.values { operation.cancel() }
    var stagedPending: [Task<PrivateAuthResponse, Error>] = []
    for attempt in container.stagedAttempts.values {
      stagedPending.append(contentsOf: cancelStagedAttempt(attempt, containerKey: key))
    }
    container.stagedAttempts = container.stagedAttempts.filter { $0.value.commitTask != nil }
    let predecessor = container.tail
    let cookies = container.cookies
    let clearing = Task {
      await predecessor.value
      do { try await cookies.clear() }
      catch { throw AuthTransportFailure.storage }
    }
    container.tail = Task { _ = await clearing.result }
    containers[key] = container
    for operation in stagedPending { _ = await operation.result }
    try await clearing.value
  }

  private func cancelStagedAttempt(
    _ attempt: StagedAttempt, containerKey key: String
  ) -> [Task<PrivateAuthResponse, Error>] {
    attempt.commitTask?.cancel()
    var pending: [Task<PrivateAuthResponse, Error>] = []
    for (requestId, operation) in attempt.requests {
      operation.cancel()
      if runningRequests.contains(key + "\n" + requestId) { pending.append(operation) }
    }
    return pending
  }

  private func pruneContainerIfIdle(_ key: String) {
    guard let container = containers[key],
      !container.hasLiveStore,
      container.requests.isEmpty,
      container.stagedAttempts.isEmpty
    else { return }
    containers.removeValue(forKey: key)
  }

  private func resolveContainer(
    key: String, origin: URL, sessionHandle: String, authBase: String
  ) throws -> Container {
    if let existing = containers[key] {
      guard existing.authBase == authBase else { throw AuthTransportFailure.invalidRequest }
      return existing
    }
    do {
      return Container(
        authBase: authBase,
        cookies: try cookieStoreFactory?(origin, sessionHandle) ?? PrivateSessionCookieStore(
          serverOrigin: origin, sessionHandle: sessionHandle, authOrigin: origin,
          keychain: keychain, mirrorKeychain: mirrorKeychain
        ), tail: Task {}
      )
    } catch { throw AuthTransportFailure.storage }
  }

  public func invalidate() async {
    invalidated = true
    var pending: [Task<PrivateAuthResponse, Error>] = []
    var stagedTails: [Task<Void, Never>] = []
    var commitTasks: [Task<Void, Error>] = []
    for container in containers.values {
      pending.append(contentsOf: container.requests.values)
      for attempt in container.stagedAttempts.values {
        pending.append(contentsOf: attempt.requests.values)
        stagedTails.append(attempt.tail)
        if let commit = attempt.commitTask { commitTasks.append(commit) }
      }
    }
    for operation in pending { operation.cancel() }
    for commit in commitTasks { commit.cancel() }
    for operation in pending { _ = await operation.result }
    for commit in commitTasks { _ = await commit.result }
    for tail in stagedTails { await tail.value }
    for container in containers.values { await container.tail.value }
    containers.removeAll()
  }
}
