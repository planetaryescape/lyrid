import Foundation
import Security

public protocol PrivateSessionKeychainClient: Sendable {
  func copyMatching(_ query: [String: Any]) -> (OSStatus, Data?)
  func add(_ attributes: [String: Any]) -> OSStatus
  func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus
  func delete(_ query: [String: Any]) -> OSStatus
}

public struct SecurityPrivateSessionKeychainClient: PrivateSessionKeychainClient {
  public init() {}

  public func copyMatching(_ query: [String: Any]) -> (OSStatus, Data?) {
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    return (status, result as? Data)
  }

  public func add(_ attributes: [String: Any]) -> OSStatus {
    SecItemAdd(attributes as CFDictionary, nil)
  }

  public func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus {
    SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
  }

  public func delete(_ query: [String: Any]) -> OSStatus {
    SecItemDelete(query as CFDictionary)
  }
}

fileprivate struct PrivateSessionCookieRecord: Codable, Sendable {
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

public struct StagedCookieJar: Sendable {
  public static let maxCookies = 64
  public static let maxBytes = 65_536
  public let authOrigin: URL
  fileprivate var records: [PrivateSessionCookieRecord]

  public init(authOrigin: URL) throws(PrivateSessionCookieStore.StorageError) {
    guard Self.isOrigin(authOrigin) else { throw .invalidScope }
    self.authOrigin = authOrigin
    self.records = []
  }

  fileprivate init(authOrigin: URL, records: [PrivateSessionCookieRecord]) {
    self.authOrigin = authOrigin
    self.records = records
  }

  public mutating func receive(
    _ cookies: [HTTPCookie], from responseURL: URL, now: Date
  ) throws(PrivateSessionCookieStore.StorageError) {
    try receive(cookies, from: responseURL, now: now, enforceLimits: true)
  }

  fileprivate mutating func receive(
    _ cookies: [HTTPCookie], from responseURL: URL, now: Date, enforceLimits: Bool
  ) throws(PrivateSessionCookieStore.StorageError) {
    guard Self.matchesOrigin(responseURL, authOrigin: authOrigin) else { throw .originRefused }
    var updated = records.filter { $0.expires.map { $0 > now } ?? true }
    for cookie in cookies where Self.admits(cookie, authOrigin: authOrigin) {
      let record = PrivateSessionCookieRecord(cookie)
      updated.removeAll {
        record.name == $0.name && record.domain == $0.domain && record.path == $0.path
      }
      if cookie.expiresDate.map({ $0 > now }) ?? true {
        updated.append(record)
      }
      if enforceLimits {
        guard updated.count <= Self.maxCookies,
          updated.reduce(0, {
            $0 + $1.name.utf8.count + $1.value.utf8.count
              + $1.domain.utf8.count + $1.path.utf8.count
          }) <= Self.maxBytes
        else { throw .limitExceeded }
      }
    }
    records = updated
  }

  public mutating func cookies(
    for requestURL: URL, now: Date
  ) throws(PrivateSessionCookieStore.StorageError) -> [HTTPCookie] {
    guard Self.matchesOrigin(requestURL, authOrigin: authOrigin) else { throw .originRefused }
    records = records.filter { $0.expires.map { $0 > now } ?? true }
    let encodedPath = requestURL.path(percentEncoded: true)
    let path = encodedPath.isEmpty ? "/" : encodedPath
    return records.compactMap(\.cookie).filter {
      path == $0.path
        || (path.hasPrefix($0.path)
          && ($0.path.hasSuffix("/") || path.dropFirst($0.path.count).hasPrefix("/")))
    }.sorted { $0.path.count > $1.path.count }
  }

  fileprivate static func isOrigin(_ url: URL) -> Bool {
    url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil
      && url.query == nil && url.fragment == nil && (url.path.isEmpty || url.path == "/")
  }

  fileprivate static func matchesOrigin(_ url: URL, authOrigin: URL) -> Bool {
    url.scheme == "https" && url.host == authOrigin.host
      && (url.port ?? 443) == (authOrigin.port ?? 443)
      && url.user == nil && url.password == nil
  }

  fileprivate static func admits(_ cookie: HTTPCookie, authOrigin: URL) -> Bool {
    let domain = cookie.domain.lowercased()
    let bareDomain = domain.hasPrefix(".") ? String(domain.dropFirst()) : domain
    guard let host = authOrigin.host?.lowercased() else { return false }
    return cookie.isHTTPOnly && cookie.path.hasPrefix("/")
      && (host == bareDomain || host.hasSuffix("." + bareDomain))
  }
}

public protocol PrivateSessionCookieStorage: Sendable {
  func receive(_ cookies: [HTTPCookie], from responseURL: URL, now: Date) async throws
  func cookies(for requestURL: URL, now: Date) async throws -> [HTTPCookie]
  func replace(with staged: StagedCookieJar, now: Date) async throws
  func clear() async throws
}

public actor PrivateSessionCookieStore: PrivateSessionCookieStorage {
  public enum StorageError: Error, Equatable, Sendable {
    case invalidScope
    case originRefused
    case unavailable(OSStatus)
    case corrupt
    case limitExceeded
    case cancelled
  }

  private struct Scope: Codable {
    let serverOrigin: String
    let sessionHandle: String
  }

  private struct Archive: Codable {
    let authOrigin: URL
    let cookies: [PrivateSessionCookieRecord]
  }

  private let authOrigin: URL
  private let account: String
  private let service = "xyz.planetaryescape.lyrid.effectui.private-session-cookies.v1"
  private let keychain: any PrivateSessionKeychainClient
  private let mirrorKeychain: (any PrivateSessionKeychainClient)?

  public init(
    serverOrigin: URL,
    sessionHandle: String,
    authOrigin: URL,
    keychain: any PrivateSessionKeychainClient = SecurityPrivateSessionKeychainClient(),
    mirrorKeychain: (any PrivateSessionKeychainClient)? = nil
  ) throws(StorageError) {
    guard StagedCookieJar.isOrigin(serverOrigin), StagedCookieJar.isOrigin(authOrigin),
      !sessionHandle.isEmpty
    else { throw StorageError.invalidScope }
    self.authOrigin = authOrigin
    self.keychain = keychain
    self.mirrorKeychain = mirrorKeychain
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let encoded = try? encoder.encode(
      Scope(serverOrigin: serverOrigin.absoluteString, sessionHandle: sessionHandle)
    ) else { throw StorageError.invalidScope }
    account = encoded.base64EncodedString()
  }

  public func receive(_ cookies: [HTTPCookie], from responseURL: URL, now: Date) throws(StorageError) {
    guard StagedCookieJar.matchesOrigin(responseURL, authOrigin: authOrigin) else {
      throw StorageError.originRefused
    }
    var jar = StagedCookieJar(authOrigin: authOrigin, records: try read())
    try jar.receive(cookies, from: responseURL, now: now, enforceLimits: false)
    try write(jar.records)
  }

  public func cookies(for requestURL: URL, now: Date) throws(StorageError) -> [HTTPCookie] {
    guard StagedCookieJar.matchesOrigin(requestURL, authOrigin: authOrigin) else {
      throw StorageError.originRefused
    }
    let records = try read()
    var jar = StagedCookieJar(authOrigin: authOrigin, records: records)
    let selected = try jar.cookies(for: requestURL, now: now)
    if jar.records.count != records.count { try write(jar.records) }
    return selected
  }

  public func replace(with staged: StagedCookieJar, now: Date) throws(StorageError) {
    guard staged.authOrigin == authOrigin else { throw StorageError.originRefused }
    try write(staged.records.filter { $0.expires.map { $0 > now } ?? true }, cancellable: true)
  }

  public func clear() throws(StorageError) {
    try clear(using: keychain)
    if let mirrorKeychain { try? clear(using: mirrorKeychain) }
  }

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: false,
    ]
  }

  private func read() throws(StorageError) -> [PrivateSessionCookieRecord] {
    let cookies = try read(using: keychain)
    if !cookies.isEmpty, let mirrorKeychain {
      mirrorIfNeeded(cookies, using: mirrorKeychain)
    }
    return cookies
  }

  private func read(
    using client: any PrivateSessionKeychainClient
  ) throws(StorageError) -> [PrivateSessionCookieRecord] {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    let (status, data) = client.copyMatching(request)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess else { throw StorageError.unavailable(status) }
    guard let data,
      let archive = try? JSONDecoder().decode(Archive.self, from: data),
      archive.authOrigin == authOrigin,
      archive.cookies.allSatisfy({ record in
        guard let cookie = record.cookie else { return false }
        return StagedCookieJar.admits(cookie, authOrigin: authOrigin)
      })
    else { throw StorageError.corrupt }
    return archive.cookies
  }

  private func mirrorIfNeeded(
    _ cookies: [PrivateSessionCookieRecord],
    using client: any PrivateSessionKeychainClient
  ) {
    guard let data = try? JSONEncoder().encode(Archive(authOrigin: authOrigin, cookies: cookies))
    else { return }
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    let (status, existing) = client.copyMatching(request)
    if status == errSecSuccess, existing == data { return }
    try? write(data, using: client, cancellable: false)
  }

  private func write(
    _ cookies: [PrivateSessionCookieRecord], cancellable: Bool = false
  ) throws(StorageError) {
    if cookies.isEmpty {
      if cancellable && Task.isCancelled { throw StorageError.cancelled }
      try clear()
      return
    }
    guard let data = try? JSONEncoder().encode(Archive(authOrigin: authOrigin, cookies: cookies))
    else { throw StorageError.corrupt }
    if cancellable && Task.isCancelled { throw StorageError.cancelled }
    try write(data, using: keychain, cancellable: cancellable)
    if let mirrorKeychain {
      try? write(data, using: mirrorKeychain, cancellable: cancellable)
    }
  }

  private func write(
    _ data: Data, using client: any PrivateSessionKeychainClient, cancellable: Bool
  ) throws(StorageError) {
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    let status = client.update(query, attributes: attributes)
    if status == errSecItemNotFound {
      let addition = query.merging(attributes) { _, value in value }
      if cancellable && Task.isCancelled { throw StorageError.cancelled }
      let added = client.add(addition)
      guard added == errSecSuccess else { throw StorageError.unavailable(added) }
    } else if status != errSecSuccess {
      throw StorageError.unavailable(status)
    }
  }

  private func clear(using client: any PrivateSessionKeychainClient) throws(StorageError) {
    let status = client.delete(query)
    if status == errSecSuccess || status == errSecItemNotFound { return }
    guard let empty = try? JSONEncoder().encode(Archive(authOrigin: authOrigin, cookies: []))
    else { throw StorageError.corrupt }
    let attributes: [String: Any] = [
      kSecValueData as String: empty,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    let updated = client.update(query, attributes: attributes)
    guard updated == errSecSuccess || updated == errSecItemNotFound else {
      throw StorageError.unavailable(updated)
    }
  }
}
