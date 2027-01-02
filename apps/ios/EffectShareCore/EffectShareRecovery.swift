import Foundation
import Security

public enum EffectShareRecovery {
  private struct CookieScope: Codable {
    let serverOrigin: String
    let sessionHandle: String
  }

  private struct ConfigWire: Decodable {
    let version: Int
    let authBaseUrl: String
    let convexUrl: String
    let convexSiteUrl: String
    let capabilities: ShareServerCapabilities
  }

  private struct Candidate {
    let serverOrigin: String
    let sessionHandle: String
    let group: String
    let modified: Date
  }

  public static func resolve(now: Date = Date()) async -> ShareAccountSnapshot? {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    configuration.urlCredentialStorage = nil
    configuration.timeoutIntervalForRequest = 20
    let blocker = EffectShareRedirectBlocker()
    let session = URLSession(configuration: configuration, delegate: blocker, delegateQueue: nil)
    for candidate in candidates() {
      if let snapshot = try? await resolve(candidate, session: session, now: now) {
        return snapshot
      }
    }
    return nil
  }

  private static func candidates() -> [Candidate] {
    var found: [Candidate] = []
    for group in EffectShareConstants.keychainGroups {
      var request: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: EffectShareConstants.cookieService,
        kSecAttrAccessGroup as String: group,
        kSecReturnAttributes as String: true,
        kSecMatchLimit as String: kSecMatchLimitAll,
      ]
      var result: CFTypeRef?
      let status = SecItemCopyMatching(request as CFDictionary, &result)
      guard status == errSecSuccess, let items = result as? [[String: Any]] else {
        continue
      }
      for item in items {
        guard let account = item[kSecAttrAccount as String] as? String,
          let data = Data(base64Encoded: account),
          let scope = try? JSONDecoder().decode(CookieScope.self, from: data),
          scope.sessionHandle == "server:\(scope.serverOrigin)",
          EffectShareValidation.isOrigin(scope.serverOrigin, allowInsecureLoopback: false)
        else { continue }
        let modified = item[kSecAttrModificationDate as String] as? Date ?? .distantPast
        found.append(
          Candidate(
            serverOrigin: scope.serverOrigin, sessionHandle: scope.sessionHandle,
            group: group, modified: modified))
      }
      request.removeAll()
    }
    return found.sorted { $0.modified > $1.modified }
  }

  private static func resolve(
    _ candidate: Candidate, session: URLSession, now: Date
  ) async throws -> ShareAccountSnapshot {
    guard let origin = URL(string: candidate.serverOrigin),
      let configURL = URL(string: candidate.serverOrigin + "/api/mobile/config")
    else { throw EffectShareError.unavailable }
    var configRequest = URLRequest(
      url: configURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
    configRequest.setValue("application/json", forHTTPHeaderField: "Accept")
    configRequest.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    let (configData, configResponse) = try await session.data(for: configRequest)
    guard let configHTTP = configResponse as? HTTPURLResponse,
      configHTTP.statusCode == 200, configHTTP.url == configURL,
      configData.count <= 16_384,
      let wire = try? JSONDecoder().decode(ConfigWire.self, from: configData),
      wire.version == 1,
      EffectShareValidation.isOrigin(candidate.serverOrigin, allowInsecureLoopback: false),
      EffectShareValidation.isSameOriginBase(wire.authBaseUrl, under: candidate.serverOrigin),
      EffectShareValidation.isOrigin(wire.convexUrl, allowInsecureLoopback: true),
      EffectShareValidation.isOrigin(wire.convexSiteUrl, allowInsecureLoopback: true),
      wire.capabilities.validate()
    else { throw EffectShareError.unavailable }
    guard let target = URL(string: wire.authBaseUrl + "/convex/token"),
      let store = try? PrivateSessionCookieStore(
        serverOrigin: origin, sessionHandle: candidate.sessionHandle, authOrigin: origin,
        keychain: SharedKeychainClient(accessGroup: candidate.group))
    else { throw EffectShareError.unavailable }
    let cookies = try await store.cookies(for: target, now: now)
    guard !cookies.isEmpty else { throw EffectShareError.signedOut }
    var request = URLRequest(
      url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
    request.httpMethod = "GET"
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    request.setValue(candidate.serverOrigin, forHTTPHeaderField: "Origin")
    for (name, value) in HTTPCookie.requestHeaderFields(with: cookies) {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let (tokenData, tokenResponse) = try await session.data(for: request)
    guard let tokenHTTP = tokenResponse as? HTTPURLResponse,
      tokenHTTP.statusCode == 200, tokenHTTP.url == target,
      tokenData.count <= 65_536,
      let reply = try? JSONSerialization.jsonObject(with: tokenData) as? [String: Any],
      let token = reply["token"] as? String
    else { throw EffectShareError.unavailable }
    guard let claims = Self.claims(token),
      claims.issuer == wire.convexSiteUrl, claims.audience == "convex",
      claims.expiresAt > now.timeIntervalSince1970
    else { throw EffectShareError.signedOut }
    let snapshot = ShareAccountSnapshot(
      serverOrigin: candidate.serverOrigin, authBaseUrl: wire.authBaseUrl,
      convexUrl: wire.convexUrl, convexSiteUrl: wire.convexSiteUrl,
      sessionHandle: candidate.sessionHandle, authUserId: claims.subject,
      readerId: claims.subject, sessionId: claims.sessionId, isOwner: false,
      isDefaultServer: candidate.serverOrigin == "https://reader.bhekani.com",
      capabilities: wire.capabilities)
    try snapshot.validate()
    return snapshot
  }

  private static func claims(
    _ token: String
  ) -> (subject: String, sessionId: String, issuer: String, audience: String, expiresAt: Double)? {
    let parts = token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3 else { return nil }
    var base64 = String(parts[1]).replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 { base64.append("=") }
    guard let data = Data(base64Encoded: base64),
      let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let subject = payload["sub"] as? String, !subject.isEmpty,
      let sessionId = payload["sessionId"] as? String, !sessionId.isEmpty,
      let issuer = payload["iss"] as? String,
      let audience = payload["aud"] as? String,
      let expiresAt = payload["exp"] as? Double
    else { return nil }
    return (subject, sessionId, issuer, audience, expiresAt)
  }
}
