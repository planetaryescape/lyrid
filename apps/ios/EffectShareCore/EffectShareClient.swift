import CryptoKit
import Foundation

final class EffectShareRedirectBlocker: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

public final class EffectShareClient: @unchecked Sendable {
  public typealias TokenProvider = @Sendable (ShareAccountSnapshot) async throws -> String
  private let session: URLSession
  private let redirectBlocker: EffectShareRedirectBlocker?
  private let now: @Sendable () -> Date
  private let tokenProvider: TokenProvider?

  public init(
    session: URLSession? = nil, now: @escaping @Sendable () -> Date = Date.init,
    tokenProvider: TokenProvider? = nil
  ) {
    if let session {
      self.session = session
      self.redirectBlocker = nil
    } else {
      let configuration = URLSessionConfiguration.ephemeral
      configuration.httpShouldSetCookies = false
      configuration.httpCookieStorage = nil
      configuration.urlCache = nil
      configuration.urlCredentialStorage = nil
      configuration.timeoutIntervalForRequest = 180
      configuration.timeoutIntervalForResource = 300
      let blocker = EffectShareRedirectBlocker()
      self.redirectBlocker = blocker
      self.session = URLSession(configuration: configuration, delegate: blocker, delegateQueue: nil)
    }
    self.now = now
    self.tokenProvider = tokenProvider
  }

  public func deliver(
    item: ShareOutboxItem, snapshot: ShareAccountSnapshot, fileURL: URL? = nil
  ) async -> ShareDeliveryReport {
    do {
      try snapshot.validate()
      guard item.accountKey == snapshot.accountKey else {
        throw EffectShareError.signedOut
      }
      let token = try await fetchToken(snapshot: snapshot)
      switch item.kind {
      case .link:
        guard let url = item.url else { throw EffectShareError.invalidLink }
        let articleId = try await saveLink(url, snapshot: snapshot, token: token)
        return ShareDeliveryReport(
          itemId: item.id, kind: .link, outcome: .saved, articleId: articleId)
      case .document:
        guard let format = item.format, format == "pdf" || format == "epub",
          let fileName = item.fileName, let fileURL
        else { throw EffectShareError.invalidFile }
        let importId = try await startImport(
          fileURL: fileURL, fileName: fileName, format: format,
          snapshot: snapshot, token: token)
        return ShareDeliveryReport(
          itemId: item.id, kind: .document, outcome: .importing,
          importId: importId.isEmpty ? nil : importId)
      }
    } catch let error as EffectShareError {
      switch error {
      case .signedOut, .unavailable, .queued:
        return ShareDeliveryReport(
          itemId: item.id, kind: item.kind, outcome: .queued,
          message: error.isRetryable && error != .signedOut
            ? nil : error.errorDescription)
      default:
        return ShareDeliveryReport(
          itemId: item.id, kind: item.kind, outcome: .rejected,
          message: error.errorDescription)
      }
    } catch {
      return ShareDeliveryReport(
        itemId: item.id, kind: item.kind, outcome: .queued,
        message: nil)
    }
  }

  private func fetchToken(snapshot: ShareAccountSnapshot) async throws -> String {
    if let tokenProvider {
      let token = try await tokenProvider(snapshot)
      try Self.validateToken(token, snapshot: snapshot, now: now())
      return token
    }
    guard let origin = URL(string: snapshot.serverOrigin),
      let target = URL(string: snapshot.authBaseUrl + "/convex/token")
    else { throw EffectShareError.unavailable }
    var cookies: [HTTPCookie] = []
    for group in EffectShareConstants.keychainGroups {
      guard
        let store = try? PrivateSessionCookieStore(
          serverOrigin: origin, sessionHandle: snapshot.sessionHandle, authOrigin: origin,
          keychain: SharedKeychainClient(accessGroup: group))
      else { continue }
      if let found = try? await store.cookies(for: target, now: now()), !found.isEmpty {
        cookies = found
        break
      }
    }
    guard !cookies.isEmpty else { throw EffectShareError.signedOut }
    var request = URLRequest(
      url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
    request.httpMethod = "GET"
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    request.setValue(snapshot.serverOrigin, forHTTPHeaderField: "Origin")
    for (name, value) in HTTPCookie.requestHeaderFields(with: cookies) {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let (data, response) = try await exchange(request, target: target)
    if response.statusCode == 401 || response.statusCode == 403 {
      throw EffectShareError.signedOut
    }
    guard response.statusCode == 200, data.count <= 65_536,
      let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let token = reply["token"] as? String
    else { throw EffectShareError.queued("Lyrid Effect could not refresh the session.") }
    try Self.validateToken(token, snapshot: snapshot, now: now())
    return token
  }

  public static func validateToken(
    _ token: String, snapshot: ShareAccountSnapshot, now: Date
  ) throws {
    let parts = token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, let payload = Self.base64URL(payload: String(parts[1])),
      let claims = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
      claims["aud"] as? String == "convex",
      claims["iss"] as? String == snapshot.convexSiteUrl,
      claims["sub"] as? String == snapshot.authUserId,
      claims["sessionId"] as? String == snapshot.sessionId,
      let exp = claims["exp"] as? Double, exp > now.timeIntervalSince1970
    else { throw EffectShareError.signedOut }
  }

  private static func base64URL(payload: String) -> Data? {
    var base64 = payload.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 { base64.append("=") }
    return Data(base64Encoded: base64)
  }

  private func saveLink(
    _ url: String, snapshot: ShareAccountSnapshot, token: String
  ) async throws -> String {
    guard EffectShareValidation.articleURL(url) != nil else {
      throw EffectShareError.invalidLink
    }
    let added = try await convex(
      kind: "action", path: "actions/addArticleByUrl:add", args: ["url": url],
      snapshot: snapshot, token: token)
    guard let added = added as? [String: Any],
      let articleId = added["articleId"] as? String, !articleId.isEmpty
    else { throw EffectShareError.rejected("Lyrid could not save this page. Try again.") }
    if (added["needsText"] as? Bool) == true {
      throw EffectShareError.rejected(
        "This page needs its text pasted. Open Lyrid Effect to add it.")
    }
    _ = try await convex(
      kind: "mutation", path: "savedArticles:save", args: ["articleId": articleId],
      snapshot: snapshot, token: token)
    return articleId
  }

  private func startImport(
    fileURL: URL, fileName: String, format: String,
    snapshot: ShareAccountSnapshot, token: String
  ) async throws -> String {
    let metadata: (size: Int, sha256: String)
    do {
      metadata = try Self.metadata(for: fileURL)
    } catch {
      throw EffectShareError.unreadable
    }
    let generated = try await convex(
      kind: "mutation", path: "documentImports:generateUploadUrl",
      args: ["sha256": metadata.sha256, "size": metadata.size, "format": format],
      snapshot: snapshot, token: token)
    guard let address = generated as? String,
      let uploadURL = URL(string: address),
      EffectShareValidation.isOrigin(
        "\(uploadURL.scheme ?? "")://\(uploadURL.host ?? "")\(uploadURL.port.map { ":\($0)" } ?? "")",
        allowInsecureLoopback: true),
      uploadURL.query == nil, uploadURL.fragment == nil
    else { throw EffectShareError.queued("Lyrid Effect could not start the upload.") }
    var request = URLRequest(url: uploadURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
    request.httpMethod = "POST"
    request.setValue(
      format == "epub" ? "application/epub+zip" : "application/pdf",
      forHTTPHeaderField: "Content-Type")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    let uploadResponse: (Data, URLResponse)
    do {
      uploadResponse = try await session.upload(for: request, fromFile: fileURL)
    } catch {
      throw EffectShareError.queued("The upload did not finish. It will retry when you are online.")
    }
    guard let response = uploadResponse.1 as? HTTPURLResponse, response.statusCode == 200,
      let body = try? JSONSerialization.jsonObject(with: uploadResponse.0) as? [String: Any],
      let storageId = body["storageId"] as? String
    else { throw EffectShareError.queued("The upload did not finish. It will retry when you are online.") }
    let started = try await convex(
      kind: "mutation", path: "documentImports:start",
      args: ["storageId": storageId, "fileName": fileName, "format": format],
      snapshot: snapshot, token: token)
    guard let started = started as? [String: Any] else {
      throw EffectShareError.rejected("Lyrid could not start reading this file.")
    }
    if (started["ok"] as? Bool) != true {
      let message = (started["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      throw EffectShareError.rejected(
        message?.isEmpty == false ? message! : "Lyrid could not start reading this file.")
    }
    return started["importId"] as? String ?? ""
  }

  private static func metadata(for url: URL) throws -> (size: Int, sha256: String) {
    let values = try url.resourceValues(forKeys: [.fileSizeKey])
    guard let size = values.fileSize, size >= 0 else { throw EffectShareError.unreadable }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hash = SHA256()
    while true {
      let chunk = try handle.read(upToCount: 1024 * 1024) ?? Data()
      if chunk.isEmpty { break }
      hash.update(data: chunk)
    }
    let hex = hash.finalize().map { String(format: "%02x", $0) }.joined()
    return (size, hex)
  }

  private func convex(
    kind: String, path: String, args: [String: Any],
    snapshot: ShareAccountSnapshot, token: String
  ) async throws -> Any {
    guard let target = URL(string: snapshot.convexUrl + "/api/" + kind) else {
      throw EffectShareError.unavailable
    }
    var request = URLRequest(
      url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 180)
    request.httpMethod = "POST"
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    request.setValue(snapshot.serverOrigin, forHTTPHeaderField: "Origin")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let body: [String: Any] = [
      "path": path, "format": "convex_encoded_json", "args": [args],
    ]
    guard JSONSerialization.isValidJSONObject(body),
      let data = try? JSONSerialization.data(withJSONObject: body)
    else { throw EffectShareError.unavailable }
    request.httpBody = data
    let (replyData, response) = try await exchange(request, target: target)
    if response.statusCode == 401 || response.statusCode == 403 {
      throw EffectShareError.signedOut
    }
    guard response.statusCode == 200, replyData.count <= 2 * 1024 * 1024,
      let reply = try? JSONSerialization.jsonObject(with: replyData) as? [String: Any]
    else {
      throw EffectShareError.queued("Lyrid Effect could not reach your server. It will retry.")
    }
    guard let status = reply["status"] as? String else {
      throw EffectShareError.queued("Lyrid Effect could not reach your server. It will retry.")
    }
    if status == "success" {
      return reply["value"] ?? NSNull()
    }
    if status == "error" {
      let detail = (reply["errorData"] as? String)
        ?? (reply["errorMessage"] as? String)
        ?? "Lyrid could not save this. Try again."
      throw EffectShareError.rejected(detail)
    }
    throw EffectShareError.queued("Lyrid Effect could not reach your server. It will retry.")
  }

  private func exchange(
    _ request: URLRequest, target: URL
  ) async throws -> (Data, HTTPURLResponse) {
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await session.data(for: request)
    } catch {
      throw EffectShareError.queued("Lyrid Effect could not reach your server. It will retry.")
    }
    guard let http = response as? HTTPURLResponse,
      http.url?.absoluteString == target.absoluteString
    else {
      throw EffectShareError.queued("Lyrid Effect could not reach your server. It will retry.")
    }
    return (data, http)
  }
}
