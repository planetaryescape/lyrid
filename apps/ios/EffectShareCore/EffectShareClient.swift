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
  private let pageSession: URLSession
  private let redirectBlocker: EffectShareRedirectBlocker?
  private let now: @Sendable () -> Date
  private let tokenProvider: TokenProvider?

  public init(
    session: URLSession? = nil, pageSession: URLSession? = nil,
    now: @escaping @Sendable () -> Date = Date.init,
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
    if let pageSession {
      self.pageSession = pageSession
    } else if let session {
      self.pageSession = session
    } else {
      let configuration = URLSessionConfiguration.ephemeral
      configuration.httpShouldSetCookies = false
      configuration.httpCookieStorage = nil
      configuration.urlCache = nil
      configuration.urlCredentialStorage = nil
      configuration.timeoutIntervalForRequest = 20
      self.pageSession = URLSession(configuration: configuration)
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
        let articleId = try await saveLink(
          url, title: item.title, html: item.html, text: item.text,
          snapshot: snapshot, token: token)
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
    _ url: String, title: String?, html: String?, text: String?,
    snapshot: ShareAccountSnapshot, token: String
  ) async throws -> String {
    guard EffectShareValidation.articleURL(url) != nil else {
      throw EffectShareError.invalidLink
    }
    let first = try await addArticle(
      url, html: html, snapshot: snapshot, token: token)
    let initialText = Self.usefulText(text) ?? Self.plainText(fromHTML: html ?? "")
    if !first.needsText {
      try await saveArticle(first.articleId, snapshot: snapshot, token: token)
      return first.articleId
    }
    if let initialText {
      let heading = Self.bestTitle(title, fallback: nil, url: url)
      try await saveText(
        first.articleId, title: heading, text: initialText,
        snapshot: snapshot, token: token)
      try await saveArticle(first.articleId, snapshot: snapshot, token: token)
      return first.articleId
    }
    if let page = try? await fetchPage(url) {
      let finalTitle = Self.bestTitle(title, fallback: page.title, url: page.finalURL)
      if page.finalURL != url {
        let added = try await addArticle(
          page.finalURL, html: page.html, snapshot: snapshot, token: token)
        if !added.needsText {
          try await saveArticle(added.articleId, snapshot: snapshot, token: token)
          return added.articleId
        }
        if let body = Self.usefulText(page.text)
          ?? Self.plainText(fromHTML: page.html ?? "")
        {
          try await saveText(
            added.articleId, title: finalTitle, text: body,
            snapshot: snapshot, token: token)
          try await saveArticle(added.articleId, snapshot: snapshot, token: token)
          return added.articleId
        }
      } else if let body = Self.usefulText(page.text)
        ?? Self.plainText(fromHTML: page.html ?? "")
      {
        try await saveText(
          first.articleId, title: finalTitle, text: body,
          snapshot: snapshot, token: token)
        try await saveArticle(first.articleId, snapshot: snapshot, token: token)
        return first.articleId
      }
    }
    throw EffectShareError.rejected(
      "This page needs its text pasted. Open Lyrid Effect to add it.")
  }

  private func addArticle(
    _ url: String, html: String?, snapshot: ShareAccountSnapshot, token: String
  ) async throws -> (articleId: String, needsText: Bool) {
    var args: [String: Any] = ["url": url]
    if let html, !html.isEmpty { args["html"] = html }
    let added = try await convex(
      kind: "action", path: "actions/addArticleByUrl:add", args: args,
      snapshot: snapshot, token: token)
    guard let added = added as? [String: Any],
      let articleId = added["articleId"] as? String, !articleId.isEmpty
    else { throw EffectShareError.rejected("Lyrid could not save this page. Try again.") }
    return (articleId, (added["needsText"] as? Bool) == true)
  }

  private func saveText(
    _ articleId: String, title: String, text: String,
    snapshot: ShareAccountSnapshot, token: String
  ) async throws {
    _ = try await convex(
      kind: "mutation", path: "articleExtraction:saveText",
      args: ["articleId": articleId, "title": title, "text": text],
      snapshot: snapshot, token: token)
  }

  private func saveArticle(
    _ articleId: String, snapshot: ShareAccountSnapshot, token: String
  ) async throws {
    _ = try await convex(
      kind: "mutation", path: "savedArticles:save", args: ["articleId": articleId],
      snapshot: snapshot, token: token)
  }

  private func fetchPage(
    _ url: String
  ) async throws -> (finalURL: String, html: String?, text: String?, title: String?) {
    guard let target = EffectShareValidation.articleURL(url) else {
      throw EffectShareError.invalidLink
    }
    var request = URLRequest(
      url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
    request.httpMethod = "GET"
    request.setValue("text/html,application/xhtml+xml", forHTTPHeaderField: "Accept")
    request.setValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      forHTTPHeaderField: "User-Agent")
    let (data, response) = try await pageSession.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
      let finalURL = http.url?.absoluteString,
      EffectShareValidation.articleURL(finalURL) != nil, !data.isEmpty
    else { throw EffectShareError.unreadable }
    let html = String(decoding: data.prefix(2_000_000), as: UTF8.self)
    return (
      finalURL, html, Self.plainText(fromHTML: html),
      Self.pageTitle(fromHTML: html)
    )
  }

  private static func usefulText(_ value: String?) -> String? {
    guard let value else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : String(trimmed.prefix(250_000))
  }

  private static func bestTitle(_ provided: String?, fallback: String?, url: String) -> String {
    let host = (EffectShareValidation.articleURL(url)?.host() ?? "").replacing(
      /^www\./, with: "")
    let trimmed = provided?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !trimmed.isEmpty, trimmed.lowercased() != host.lowercased(),
      URL(string: trimmed)?.scheme == nil
    {
      return String(trimmed.prefix(200))
    }
    let next = fallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !next.isEmpty { return String(next.prefix(200)) }
    return trimmed.isEmpty ? (host.isEmpty ? "Your link" : host) : trimmed
  }

  private static func pageTitle(fromHTML html: String) -> String? {
    guard
      let regex = try? NSRegularExpression(
        pattern: "<title[^>]*>(.*?)</title>", options: [.caseInsensitive, .dotMatchesLineSeparators]),
      let match = regex.firstMatch(
        in: html, options: [], range: NSRange(html.startIndex..., in: html)),
      let range = Range(match.range(at: 1), in: html)
    else { return nil }
    let raw = String(html[range])
    let stripped = decodeEntities(raw.replacingOccurrences(
      of: "<[^>]+>", with: " ", options: .regularExpression))
    let trimmed = stripped.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return trimmed.isEmpty ? nil : String(trimmed.prefix(200))
  }

  private static func plainText(fromHTML html: String) -> String? {
    guard !html.isEmpty else { return nil }
    var text = html.replacingOccurrences(
      of: "(?is)<(script|style|noscript|svg|template)[^>]*>.*?</\\1>", with: " ",
      options: .regularExpression)
    text = text.replacingOccurrences(
      of: "(?i)<(br|/p|/div|/li|/h[1-6]|/article|/section|/tr)[^>]*>", with: "\n",
      options: .regularExpression)
    text = text.replacingOccurrences(of: "(?s)<[^>]+>", with: " ", options: .regularExpression)
    text = decodeEntities(text)
    let lines = text.split(whereSeparator: \.isNewline).map { line in
      line.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }.filter { !$0.isEmpty }
    let joined = lines.joined(separator: "\n")
    return joined.isEmpty ? nil : String(joined.prefix(250_000))
  }

  private static func decodeEntities(_ value: String) -> String {
    value.replacingOccurrences(of: "&nbsp;", with: " ")
      .replacingOccurrences(of: "&amp;", with: "&")
      .replacingOccurrences(of: "&lt;", with: "<")
      .replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "&quot;", with: "\"")
      .replacingOccurrences(of: "&#39;", with: "'")
      .replacingOccurrences(of: "&apos;", with: "'")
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
