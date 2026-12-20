import Foundation
import OSLog

struct PlanProfile: Identifiable, Codable, Sendable {
  enum Status: String, Codable {
    case ready, signedOut, permission, limit, reconnect, ineligible, configuration
    var issue: PlanFailure? {
      switch self {
      case .ready: nil
      case .permission: .permission
      case .limit: .limit
      case .ineligible: .ineligible
      case .configuration: .configuration
      case .reconnect, .signedOut: .reconnect
      }
    }
  }

  struct Credentials: Codable, Sendable {
    let access, refresh, identity: String
    let expires: Date
    let scopes: [String]
  }

  let id, subject: String
  let email: String?
  var credentials: Credentials?
  var status: Status
  var preferred: String?
  var prepare = false
  var label: String { email ?? "Account " + id.suffix(6) }
}

struct PlanModel: Identifiable, Decodable, Equatable, Sendable {
  let slug, display_name, visibility: String
  var id: String { slug }

  private static let priority = [
    "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-luna",
  ]

  static func listed(_ data: Data) throws -> [Self] {
    struct Catalog: Decodable { let models: [PlanModel] }
    var seen = Set<String>()
    return try JSONDecoder().decode(Catalog.self, from: data).models.filter {
      $0.visibility == "list" && !$0.slug.isEmpty && !$0.display_name.isEmpty
        && seen.insert($0.slug).inserted
    }
  }

  static func choices(_ models: [Self], preferred: String?) -> [Self] {
    let order = [preferred].compactMap { $0 } + priority
    return models.sorted {
      (order.firstIndex(of: $0.id) ?? order.count) < (order.firstIndex(of: $1.id) ?? order.count)
    }
  }
}

struct PlanEvents {
  private(set) var text = ""
  private(set) var completed = false
  private var line = [UInt8]()
  private var sawReturn = false
  private var lines = [String]()
  private var size = 0

  mutating func feed(_ byte: UInt8) throws -> String? {
    let afterReturn = sawReturn
    sawReturn = byte == 13
    if afterReturn && byte == 10 { return nil }
    if byte == 10 || byte == 13 {
      guard let value = String(bytes: line, encoding: .utf8) else { throw PlanFailure.interrupted }
      line.removeAll(keepingCapacity: true)
      return try read(value)
    }
    guard line.count < 4_000_000 else { throw PlanFailure.interrupted }
    line.append(byte)
    return nil
  }

  private static func refused(_ item: [String: Any]) -> Bool {
    guard let content = item["content"] as? [[String: Any]] else { return false }
    return content.contains { $0["type"] as? String == "refusal" }
  }

  mutating func read(_ line: String) throws -> String? {
    if completed { return nil }
    if !line.isEmpty {
      if line.hasPrefix("data:") {
        let value = String(line.dropFirst(5))
        size += value.utf8.count
        guard size <= 4_000_000 else { throw PlanFailure.interrupted }
        lines.append(value)
      }
      return nil
    }
    guard !lines.isEmpty else { return nil }
    defer {
      lines.removeAll(keepingCapacity: true)
      size = 0
    }
    let data = Data(lines.joined(separator: "\n").utf8)
    guard let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let type = event["type"] as? String
    else { throw PlanFailure.interrupted }
    let part = event["part"] as? [String: Any]
    let item = event["item"] as? [String: Any]
    let response = event["response"] as? [String: Any]
    let output = response?["output"] as? [[String: Any]]
    if part?["type"] as? String == "refusal" || item.map(Self.refused) == true
      || output?.contains(where: Self.refused) == true
    {
      throw PlanFailure.filtered
    }
    switch type {
    case "response.refusal.delta", "response.refusal.done":
      throw PlanFailure.filtered
    case "response.output_text.delta":
      guard let delta = event["delta"] as? String, text.utf8.count + delta.utf8.count < 2_000_000
      else {
        throw PlanFailure.interrupted
      }
      text += delta
      return delta
    case "response.completed": completed = true
    case "error", "response.failed":
      let reason = (response?["error"] ?? event["error"]) as? [String: Any] ?? event
      throw PlanFailure.response(
        0, code: reason["code"] as? String, param: reason["param"] as? String)
    case "response.incomplete":
      let details = response?["incomplete_details"] as? [String: Any]
      throw details?["reason"] as? String == "content_filter" ? PlanFailure.filtered : .interrupted
    default: break
    }
    return nil
  }

  func finish() throws -> String {
    let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard completed, !answer.isEmpty else { throw PlanFailure.interrupted }
    return answer
  }
}

private final class PlanRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

struct PlanClient: Sendable {
  private let session: URLSession

  init(session: URLSession? = nil) {
    let settings = URLSessionConfiguration.ephemeral
    settings.httpShouldSetCookies = false
    settings.httpCookieStorage = nil
    settings.urlCache = nil
    settings.urlCredentialStorage = nil
    settings.timeoutIntervalForRequest = 25
    settings.timeoutIntervalForResource = 130
    settings.waitsForConnectivity = false
    self.session =
      session ?? URLSession(configuration: settings, delegate: PlanRedirects(), delegateQueue: nil)
  }

  private static func form(_ endpoint: String, _ fields: [String: String]) -> URLRequest {
    var request = URLRequest(
      url: URL(string: PlanAuthorization.issuer + "/api/accounts/oauth/" + endpoint)!)
    request.httpMethod = "POST"
    request.httpBody = Data(PlanAuthorization.form(fields).utf8)
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    return request
  }

  static func failure(_ status: Int, _ data: Data, exchanging: Bool = false) -> PlanFailure {
    let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    let problem = value?["error"] as? [String: Any]
    let code =
      problem?["code"] as? String ?? value?["error"] as? String ?? value?["code"] as? String
    if exchanging, code == "invalid_grant" { return .expiredCode }
    let param = (problem?["param"] ?? value?["param"]) as? String
    return PlanFailure.response(status, code: code, param: param)
  }

  private func record(_ http: HTTPURLResponse, _ failure: PlanFailure) -> PlanFailure {
    if let id = http.value(forHTTPHeaderField: "x-request-id"),
      id.wholeMatch(of: /[A-Za-z0-9_-]{1,128}/) != nil
    {
      let log = Logger(subsystem: "xyz.planetaryescape.Marginalia", category: "reading")
      log.error(
        "ChatGPT request \(id, privacy: .private) returned \(http.statusCode) \(String(describing: failure), privacy: .public)"
      )
    }
    return failure
  }

  private func fetch(_ request: URLRequest, exchanging: Bool = false) async throws -> Data {
    let (data, response) = try await session.data(for: request)
    try Task.checkCancellation()
    guard let http = response as? HTTPURLResponse else { throw PlanFailure.temporary }
    guard http.statusCode == 200 else {
      throw record(http, Self.failure(http.statusCode, data, exchanging: exchanging))
    }
    return data
  }

  struct Tokens: Decodable {
    let access_token: String
    let token_type: String
    let refresh_token, id_token, scope: String?
    let expires_in: Double

    func profile(
      client: String, previous: PlanProfile?, verified: PlanIdentity?, refreshing: Bool,
      now: Date = .now
    ) throws -> PlanProfile {
      let old = refreshing ? previous?.credentials : nil
      guard client != PlanAuthorization.register, previous == nil || previous?.id == client,
        token_type.lowercased() == "bearer", !access_token.isEmpty, expires_in.isFinite,
        expires_in > 0,
        let refresh = refresh_token ?? old?.refresh, !refresh.isEmpty,
        let identity = id_token ?? old?.identity, !identity.isEmpty,
        let subject = verified?.subject ?? (refreshing ? previous?.subject : nil),
        id_token == nil || verified != nil
      else { throw PlanFailure.invalid }
      guard previous == nil || previous?.subject == subject else {
        throw PlanFailure.accountChanged
      }
      let granted =
        scope?.split(whereSeparator: \.isWhitespace).map(String.init) ?? old?.scopes ?? []
      let credentials = PlanProfile.Credentials(
        access: access_token, refresh: refresh, identity: identity,
        expires: now.addingTimeInterval(expires_in), scopes: granted)
      let status: PlanProfile.Status =
        granted.contains(PlanAuthorization.grant) ? .ready : .permission
      return PlanProfile(
        id: client, subject: subject, email: verified?.email ?? previous?.email,
        credentials: credentials,
        status: status, preferred: previous?.preferred,
        prepare: previous?.prepare == true && refreshing && status == .ready)
    }
  }

  func profile(
    fields: [String: String], previous: PlanProfile?, nonce: String?
  ) async throws -> PlanProfile {
    guard let client = fields["client_id"] else { throw PlanFailure.invalid }
    let refreshing = fields["grant_type"] == "refresh_token"
    guard refreshing || nonce != nil else { throw PlanFailure.invalid }
    let keys = try await fetch(
      URLRequest(url: URL(string: PlanAuthorization.issuer + "/.well-known/jwks.json")!))
    let data = try await fetch(Self.form("token", fields), exchanging: !refreshing)
    guard let tokens = try? JSONDecoder().decode(Tokens.self, from: data) else {
      throw PlanFailure.invalid
    }
    let verified: PlanIdentity?
    if let identity = tokens.id_token {
      verified = try PlanIdentity.verify(identity, keys: keys, client: client, nonce: nonce)
    } else {
      verified = nil
    }
    return try tokens.profile(
      client: client, previous: previous, verified: verified, refreshing: refreshing)
  }

  func refresh(_ profile: PlanProfile) async throws -> PlanProfile {
    guard let saved = profile.credentials else { throw PlanFailure.reconnect }
    return try await self.profile(
      fields: [
        "grant_type": "refresh_token", "client_id": profile.id,
        "refresh_token": saved.refresh, "resource": PlanAuthorization.resource,
      ], previous: profile, nonce: nil)
  }

  func revoke(_ profile: PlanProfile) async -> Bool {
    guard let saved = profile.credentials else { return true }
    var request = Self.form(
      "revoke",
      [
        "client_id": profile.id, "token": saved.refresh, "token_type_hint": "refresh_token",
      ])
    request.timeoutInterval = 6
    for attempt in 0..<3 {
      do {
        if attempt != 0 { try await Task.sleep(for: .milliseconds(400 * attempt)) }
        let _ = try await fetch(request)
        return true
      } catch let error as PlanFailure where error != .temporary { return false } catch {
        if Task.isCancelled { return false }
      }
    }
    return false
  }

  private static func api(_ endpoint: String, access: String) -> URLRequest {
    var request = URLRequest(url: URL(string: PlanAuthorization.resource + "/" + endpoint)!)
    request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
    return request
  }

  func catalog(_ access: String) async throws -> [PlanModel] {
    var request = Self.api("models", access: access)
    request.timeoutInterval = 12
    return try PlanModel.listed(await fetch(request))
  }

  static func request(_ model: String, access: String, instructions: String, input: String) throws
    -> URLRequest
  {
    var request = api("responses", access: access)
    request.httpMethod = "POST"
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: [
      "model": model, "instructions": instructions, "input": [["role": "user", "content": input]],
      "stream": true, "store": false,
    ])
    return request
  }

  func stream(
    _ model: PlanModel, access: String, instructions: String, input: String,
    delta: @MainActor @Sendable (String, PlanModel) throws -> Void
  ) async throws -> String {
    let request = try Self.request(
      model.id, access: access, instructions: instructions, input: input)
    let (bytes, response) = try await session.bytes(for: request)
    defer { bytes.task.cancel() }
    guard let http = response as? HTTPURLResponse else { throw PlanFailure.temporary }
    if http.statusCode != 200 {
      var error = Data()
      for try await byte in bytes {
        if error.count == 32_768 { break }
        error.append(byte)
      }
      throw record(http, Self.failure(http.statusCode, error))
    }
    var events = PlanEvents()
    do {
      for try await byte in bytes {
        if let change = try events.feed(byte) {
          try Task.checkCancellation()
          try await delta(change, model)
        }
        if events.completed { break }
      }
      return try events.finish()
    } catch {
      try Task.checkCancellation()
      if let failure = error as? PlanFailure {
        if failure == .filtered { throw failure }
        throw record(http, events.text.isEmpty || failure == .limit ? failure : .interrupted)
      }
      throw events.text.isEmpty ? error : PlanFailure.interrupted
    }
  }
}
