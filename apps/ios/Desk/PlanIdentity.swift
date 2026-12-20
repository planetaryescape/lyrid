import CryptoKit
import Foundation
import Security

enum PlanFailure: Error, Equatable, LocalizedError {
  case cancelled, invalid, accountChanged, permission, unavailable, reconnect, limit, configuration,
    temporary, interrupted, keychain, ineligible, model, expiredCode, verifyAccess, filtered

  var errorDescription: String? {
    switch self {
    case .cancelled: "ChatGPT sign-in was cancelled."
    case .invalid: "Couldn’t verify this sign-in. Start again."
    case .accountChanged: "That’s a different account. Choose the one you saved or add a new one."
    case .permission: "This sign-in didn’t include plan usage. Allow it when you reconnect."
    case .unavailable: "Your plan doesn’t list a model Marginalia can use."
    case .reconnect: "Sign in to ChatGPT again to continue using your plan."
    case .limit:
      "ChatGPT reported a usage limit for Marginalia. Check your usage before trying again."
    case .expiredCode: "This sign-in expired. Start again to get a new code."
    case .verifyAccess: "ChatGPT couldn’t verify your plan. Try again later."
    case .ineligible: "Your account or workspace can’t use its ChatGPT plan here."
    case .model: "That model isn’t available on this plan."
    case .configuration:
      "This connection can’t use the requested feature. Check for a Marginalia update."
    case .temporary: "ChatGPT couldn’t answer just now."
    case .filtered: AnswerSafety.message
    case .interrupted: "The answer stopped partway through. Try again."
    case .keychain: "Couldn’t open the saved connection. Unlock this device and try again."
    }
  }

  static func response(_ status: Int, code: String?, param: String? = nil) -> Self {
    switch code {
    case "content_filter", "content_policy_violation", "safety_violation", "moderation_blocked":
      return .filtered
    case "subscription_sharing_usage_limit_exceeded": return .limit
    case "subscription_sharing_user_not_eligible": return .ineligible
    case "model_not_found", "model_not_available": return .model
    case "subscription_sharing_unsupported_capability":
      return param == "model" ? .model : .configuration
    case "subscription_sharing_route_not_supported": return .configuration
    case "subscription_sharing_invalid_user": return .verifyAccess
    case "plan_disabled", "insufficient_scope": return .permission
    case "invalid_client", "chatpass_v2_scope_not_authorized",
      "chatpass_v2_invalid_authorization_context":
      return .configuration
    case "invalid_grant", "invalid_user", "invalid_token",
      "invalid_refresh_token", "token_expired", "refresh_token_expired",
      "refresh_token_invalidated",
      "refresh_token_reused":
      return .reconnect
    default:
      if status == 401 { return .reconnect }
      if status == 403 { return .permission }
      if status == 429 || status >= 500 || status == 0 { return .temporary }
      return .configuration
    }
  }
}

extension Data {
  fileprivate var planEncoded: String {
    base64EncodedString().replacingOccurrences(of: "=", with: "")
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
  }

  fileprivate init(planEncoded value: String) throws {
    let text = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(
      of: "_", with: "/")
    guard !text.isEmpty,
      let bytes = Data(
        base64Encoded: text + String(repeating: "=", count: (4 - text.count % 4) % 4))
    else {
      throw PlanFailure.invalid
    }
    self = bytes
  }
}

struct PlanAuthorization {
  static let issuer = "https://auth.openai.com"
  static let resource = "https://api.openai.com/v1"
  static let grant = "chatgpt.tokens.use.direct"
  static let register = "dynamic_agent_client"
  let host: String
  let redirect: URL
  let previous: PlanProfile?
  private let registered: String?
  let state: String
  let nonce: String
  let verifier: String
  let started = Date()

  init(host: String, redirect: URL, previous: PlanProfile?, issued: String? = nil) throws {
    if let issued {
      guard issued != Self.register, issued.wholeMatch(of: /[A-Za-z0-9._-]{1,200}/) != nil,
        previous == nil || previous?.id == issued
      else { throw PlanFailure.invalid }
    }
    registered = previous?.id ?? issued
    guard redirect.scheme == "http", redirect.host == "127.0.0.1",
      (1024...65535).contains(redirect.port ?? 0), redirect.path == "/auth/callback",
      redirect.query == nil, redirect.fragment == nil, redirect.user == nil,
      redirect.password == nil
    else { throw PlanFailure.invalid }
    self.host = host
    self.redirect = redirect
    self.previous = previous
    state = try Self.random()
    nonce = try Self.random()
    verifier = try Self.random()
  }

  private static func random() throws -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
      throw PlanFailure.invalid
    }
    return Data(bytes).planEncoded
  }

  func start() throws -> URL {
    var query = [
      "client_id": registered ?? Self.register, "response_type": "code",
      "ext_agent_host_id": host, "state": state, "nonce": nonce,
      "redirect_uri": redirect.absoluteString, "resource": Self.resource,
      "scope": "openid profile email offline_access resource.invoke " + Self.grant,
      "code_challenge": Data(SHA256.hash(data: Data(verifier.utf8))).planEncoded,
      "code_challenge_method": "S256",
    ]
    if let previous {
      query["login_hint"] = previous.email
      query["id_token_hint"] = previous.credentials?.identity
      if previous.status == .permission { query["prompt"] = "consent" }
    } else if registered == nil {
      query["agent_name_hint"] = "Marginalia"
    }
    var parts = URLComponents(string: Self.issuer + "/api/accounts/authorize")
    parts?.percentEncodedQuery = Self.form(query)
    guard let url = parts?.url else { throw PlanFailure.invalid }
    return url
  }

  static func form(_ pairs: [String: String]) -> String {
    var components = URLComponents()
    components.queryItems = pairs.keys.sorted().map { URLQueryItem(name: $0, value: pairs[$0]) }
    return (components.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
  }

  func exchange(_ answer: URL) throws -> [String: String] {
    guard Date().timeIntervalSince(started) <= 600,
      answer.scheme == ChatGPTCallback.scheme, answer.host == "callback", answer.path.isEmpty,
      answer.port == nil, answer.user == nil, answer.password == nil, answer.fragment == nil,
      let fields = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems,
      fields.count == Set(fields.map(\.name)).count
    else { throw PlanFailure.invalid }
    let values = Dictionary(uniqueKeysWithValues: fields.map { ($0.name, $0.value ?? "") })
    guard values["state"] == state else { throw PlanFailure.invalid }
    if let error = values["error"] {
      throw error == "access_denied" ? PlanFailure.cancelled : PlanFailure.invalid
    }
    guard let code = values["code"], !code.isEmpty,
      let client = values["client_id"] ?? registered, client != Self.register,
      client.wholeMatch(of: /[A-Za-z0-9._-]{1,200}/) != nil,
      registered == nil || registered == client
    else { throw PlanFailure.invalid }
    return [
      "grant_type": "authorization_code", "client_id": client, "code": code,
      "redirect_uri": redirect.absoluteString, "code_verifier": verifier, "resource": Self.resource,
    ]
  }
}

struct PlanIdentity {
  private struct Header: Decodable { let kid, alg: String }
  private struct Keys: Decodable {
    struct Key: Decodable {
      let kid, kty: String
      let n, e, alg, use: String?
    }
    let keys: [Key]
  }
  private struct Claims: Decodable {
    let sub, iss: String
    let email, azp, nonce: String?
    let iat, exp: Double
    let nbf: Double?
  }

  let subject: String
  let email: String?

  static func verify(_ token: String, keys: Data, client: String, nonce: String?, now: Date = .now)
    throws -> Self
  {
    let chunks = token.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    guard chunks.count == 3 else { throw PlanFailure.invalid }
    let json = JSONDecoder()
    let header = try json.decode(Header.self, from: Data(planEncoded: chunks[0]))
    let set = try json.decode(Keys.self, from: keys)
    guard header.alg == "RS256", !header.kid.isEmpty,
      let key = set.keys.first(where: { $0.kid == header.kid && $0.kty == "RSA" }),
      key.alg == nil || key.alg == "RS256", key.use == nil || key.use == "sig",
      let n = key.n, let e = key.e
    else { throw PlanFailure.invalid }
    let modulus = try Data(planEncoded: n)
    let exponent = try Data(planEncoded: e)
    guard (256...1024).contains(modulus.count), (1...8).contains(exponent.count) else {
      throw PlanFailure.invalid
    }
    let encoding = der(0x30, integer(modulus) + integer(exponent))
    let attributes =
      [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic]
      as CFDictionary
    guard let publicKey = SecKeyCreateWithData(encoding as CFData, attributes, nil),
      SecKeyVerifySignature(
        publicKey, .rsaSignatureMessagePKCS1v15SHA256,
        Data((chunks[0] + "." + chunks[1]).utf8) as CFData,
        try Data(planEncoded: chunks[2]) as CFData, nil)
    else { throw PlanFailure.invalid }
    let payload = try Data(planEncoded: chunks[1])
    let claims = try json.decode(Claims.self, from: payload)
    let fields = try JSONSerialization.jsonObject(with: payload) as? [String: Any]
    let audience = fields?["aud"] as? [String] ?? [fields?["aud"] as? String ?? ""]
    let time = now.timeIntervalSince1970
    guard claims.iss == PlanAuthorization.issuer, !claims.sub.isEmpty,
      audience.contains(client), (audience.count == 1 && claims.azp == nil) || claims.azp == client,
      claims.exp > time, claims.iat <= time + 60, claims.iat < claims.exp,
      (claims.nbf ?? 0) <= time + 60, nonce == nil || claims.nonce == nonce
    else { throw PlanFailure.invalid }
    return Self(subject: claims.sub, email: claims.email)
  }

  private static func integer(_ bytes: Data) -> Data {
    der(0x02, (bytes.first ?? 0) >= 128 ? Data([0]) + bytes : bytes)
  }

  private static func der(_ tag: UInt8, _ value: Data) -> Data {
    let count = value.count
    let size: [UInt8]
    if count < 128 {
      size = [UInt8(count)]
    } else if count < 256 {
      size = [0x81, UInt8(count)]
    } else {
      size = [0x82, UInt8(count >> 8), UInt8(count & 255)]
    }
    return Data([tag] + size) + value
  }
}
