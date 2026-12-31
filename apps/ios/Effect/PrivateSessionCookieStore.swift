import Foundation
import Security

public actor PrivateSessionCookieStore {
  public enum StorageError: Error {
    case invalidScope
    case originRefused
    case unavailable(OSStatus)
    case corrupt
  }

  private struct Scope: Codable {
    let serverOrigin: String
    let sessionHandle: String
  }

  private struct Record: Codable {
    let name: String
    let value: String
    let domain: String
    let path: String
    let expires: Date?

    init(_ cookie: HTTPCookie) {
      name = cookie.name
      value = cookie.value
      domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
      path = cookie.path
      expires = cookie.expiresDate
    }

    var cookie: HTTPCookie? {
      var properties: [HTTPCookiePropertyKey: Any] = [
        .name: name, .value: value, .domain: domain, .path: path,
        .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE",
      ]
      if let expires { properties[.expires] = expires }
      return HTTPCookie(properties: properties)
    }
  }

  private struct Archive: Codable {
    let authOrigin: URL
    let cookies: [Record]
  }

  private let authOrigin: URL
  private let account: String
  private let service = "xyz.planetaryescape.lyrid.effectui.private-session-cookies.v1"

  public init(serverOrigin: URL, sessionHandle: String, authOrigin: URL) throws(StorageError) {
    guard Self.isOrigin(serverOrigin), Self.isOrigin(authOrigin),
      !sessionHandle.isEmpty
    else { throw StorageError.invalidScope }
    self.authOrigin = authOrigin
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let encoded = try? encoder.encode(
      Scope(serverOrigin: serverOrigin.absoluteString, sessionHandle: sessionHandle)
    ) else { throw StorageError.invalidScope }
    account = encoded.base64EncodedString()
  }

  public func receive(_ cookies: [HTTPCookie], from responseURL: URL, now: Date) throws(StorageError) {
    guard matchesOrigin(responseURL) else { throw StorageError.originRefused }
    var records = try read().filter { $0.expires.map { $0 > now } ?? true }
    for cookie in cookies where admits(cookie) {
      let record = Record(cookie)
      records.removeAll {
        record.name == $0.name && record.domain == $0.domain && record.path == $0.path
      }
      if cookie.expiresDate.map({ $0 > now }) ?? true {
        records.append(record)
      }
    }
    try write(records)
  }

  public func cookies(for requestURL: URL, now: Date) throws(StorageError) -> [HTTPCookie] {
    guard matchesOrigin(requestURL) else { throw StorageError.originRefused }
    let records = try read()
    let active = records.filter { $0.expires.map { $0 > now } ?? true }
    if active.count != records.count { try write(active) }
    let encodedPath = requestURL.path(percentEncoded: true)
    let path = encodedPath.isEmpty ? "/" : encodedPath
    return active.compactMap(\.cookie).filter {
      path == $0.path
        || (path.hasPrefix($0.path)
          && ($0.path.hasSuffix("/") || path.dropFirst($0.path.count).hasPrefix("/")))
    }.sorted { $0.path.count > $1.path.count }
  }

  public func clear() throws(StorageError) {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw StorageError.unavailable(status)
    }
  }

  private static func isOrigin(_ url: URL) -> Bool {
    url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil
      && url.query == nil && url.fragment == nil && (url.path.isEmpty || url.path == "/")
  }

  private func matchesOrigin(_ url: URL) -> Bool {
    url.scheme == "https" && url.host == authOrigin.host
      && (url.port ?? 443) == (authOrigin.port ?? 443)
      && url.user == nil && url.password == nil
  }

  private func admits(_ cookie: HTTPCookie) -> Bool {
    let domain = cookie.domain.lowercased()
    let bareDomain = domain.hasPrefix(".") ? String(domain.dropFirst()) : domain
    guard let host = authOrigin.host?.lowercased() else { return false }
    return cookie.isSecure && cookie.isHTTPOnly && cookie.path.hasPrefix("/")
      && (host == bareDomain || host.hasSuffix("." + bareDomain))
  }

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: false,
    ]
  }

  private func read() throws(StorageError) -> [Record] {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess else { throw StorageError.unavailable(status) }
    guard let data = result as? Data,
      let archive = try? JSONDecoder().decode(Archive.self, from: data),
      archive.authOrigin == authOrigin,
      archive.cookies.allSatisfy({ record in
        guard let cookie = record.cookie else { return false }
        return admits(cookie)
      })
    else { throw StorageError.corrupt }
    return archive.cookies
  }

  private func write(_ cookies: [Record]) throws(StorageError) {
    if cookies.isEmpty {
      try clear()
      return
    }
    guard let data = try? JSONEncoder().encode(Archive(authOrigin: authOrigin, cookies: cookies))
    else { throw StorageError.corrupt }
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      let addition = query.merging(attributes) { _, value in value }
      let added = SecItemAdd(addition as CFDictionary, nil)
      guard added == errSecSuccess else { throw StorageError.unavailable(added) }
    } else if status != errSecSuccess {
      throw StorageError.unavailable(status)
    }
  }
}
