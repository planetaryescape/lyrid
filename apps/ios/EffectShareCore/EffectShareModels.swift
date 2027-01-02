import Foundation

public enum EffectShareConstants {
  public static let accountService = "xyz.planetaryescape.lyrid.effectui.share.account"
  public static let accountName = "active"
  public static let cookieService = "xyz.planetaryescape.lyrid.effectui.private-session-cookies.v1"
  public static let maxLinkBytes = 8_192

  public static var keychainGroup: String? {
    group(forInfoKey: "ShareKeychainGroup")
  }

  public static var appKeychainGroup: String? {
    group(forInfoKey: "ShareAppKeychainGroup")
  }

  public static var keychainGroups: [String] {
    var groups: [String] = []
    for group in [keychainGroup, appKeychainGroup].compactMap({ $0 })
    where !groups.contains(group) {
      groups.append(group)
    }
    return groups
  }

  private static func group(forInfoKey key: String) -> String? {
    guard
      let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
      !value.isEmpty, !value.contains("$(")
    else { return nil }
    return value
  }
}

public struct ShareServerCapabilities: Codable, Equatable, Sendable {
  public let password: Bool
  public let passkey: Bool
  public let twoFactor: Bool
  public let browserPasskeySignIn: Bool
  public let convexJwt: Bool
  public let mobileProtocolVersions: [Int]

  public init(
    password: Bool, passkey: Bool, twoFactor: Bool, browserPasskeySignIn: Bool,
    convexJwt: Bool, mobileProtocolVersions: [Int]
  ) {
    self.password = password
    self.passkey = passkey
    self.twoFactor = twoFactor
    self.browserPasskeySignIn = browserPasskeySignIn
    self.convexJwt = convexJwt
    self.mobileProtocolVersions = mobileProtocolVersions
  }

  public func validate() -> Bool {
    convexJwt && mobileProtocolVersions.contains(1)
      && mobileProtocolVersions.allSatisfy { $0 >= 1 }
      && mobileProtocolVersions.count <= 16
  }
}

public struct ShareAccountSnapshot: Codable, Equatable, Sendable {
  public let version: Int
  public let serverOrigin: String
  public let authBaseUrl: String
  public let convexUrl: String
  public let convexSiteUrl: String
  public let sessionHandle: String
  public let authUserId: String
  public let readerId: String
  public let sessionId: String
  public let isOwner: Bool?
  public let isDefaultServer: Bool?
  public let capabilities: ShareServerCapabilities?

  public init(
    version: Int = 1, serverOrigin: String, authBaseUrl: String, convexUrl: String,
    convexSiteUrl: String, sessionHandle: String, authUserId: String,
    readerId: String, sessionId: String, isOwner: Bool? = nil,
    isDefaultServer: Bool? = nil, capabilities: ShareServerCapabilities? = nil
  ) {
    self.version = version
    self.serverOrigin = serverOrigin
    self.authBaseUrl = authBaseUrl
    self.convexUrl = convexUrl
    self.convexSiteUrl = convexSiteUrl
    self.sessionHandle = sessionHandle
    self.authUserId = authUserId
    self.readerId = readerId
    self.sessionId = sessionId
    self.isOwner = isOwner
    self.isDefaultServer = isDefaultServer
    self.capabilities = capabilities
  }

  public var accountKey: String {
    "\(serverOrigin)|\(authUserId)"
  }

  public func validate() throws {
    guard version == 1,
      EffectShareValidation.isOrigin(serverOrigin, allowInsecureLoopback: false),
      EffectShareValidation.isSameOriginBase(authBaseUrl, under: serverOrigin),
      EffectShareValidation.isOrigin(convexUrl, allowInsecureLoopback: true),
      EffectShareValidation.isOrigin(convexSiteUrl, allowInsecureLoopback: true),
      !sessionHandle.isEmpty, sessionHandle.utf8.count <= 256,
      !authUserId.isEmpty, authUserId.utf8.count <= 256,
      !readerId.isEmpty, readerId.utf8.count <= 256,
      !sessionId.isEmpty, sessionId.utf8.count <= 256,
      sessionHandle == "server:\(serverOrigin)",
      capabilities?.validate() != false
    else { throw EffectShareError.invalidAccount }
  }

  public var jsonObject: [String: Any]? {
    guard let data = try? JSONEncoder().encode(self) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }
}

public enum EffectShareError: LocalizedError, Equatable {
  case invalidAccount
  case unavailable
  case invalidLink
  case invalidFile
  case fileTooLarge(Int)
  case unreadable
  case signedOut
  case queued(String)
  case rejected(String)

  public var errorDescription: String? {
    switch self {
    case .invalidAccount:
      return "Sign in to Lyrid Effect again to share."
    case .unavailable:
      return "Sharing is unavailable right now. Try again from Lyrid Effect."
    case .invalidLink:
      return "There’s no article link here. Share a web page or a PDF."
    case .invalidFile:
      return "Choose a PDF or EPUB file."
    case .fileTooLarge(let limit):
      return "That file is over \(limit) MB, which is more than Lyrid Effect can read."
    case .unreadable:
      return "That file could not be read. Try again."
    case .signedOut:
      return "Sign in to Lyrid Effect to sync this."
    case .queued(let detail):
      return detail
    case .rejected(let detail):
      return detail
    }
  }

  public var isRetryable: Bool {
    switch self {
    case .signedOut, .queued, .unavailable:
      return true
    default:
      return false
    }
  }
}

public enum EffectShareValidation {
  public static func isOrigin(
    _ value: String, allowInsecureLoopback: Bool
  ) -> Bool {
    guard value.utf16.count <= 2_048,
      value.range(of: #"^https://[^\s\\/?#@%]+$"#, options: .regularExpression) != nil
        || (allowInsecureLoopback
          && value.range(of: #"^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$"#,
            options: .regularExpression) != nil),
      let parts = URLComponents(string: value, encodingInvalidCharacters: false),
      let url = parts.url, url.absoluteString == value,
      let host = url.host()?.lowercased(), !host.isEmpty,
      url.user(percentEncoded: true) == nil, url.password(percentEncoded: true) == nil,
      url.query == nil, url.fragment == nil, url.path.isEmpty,
      parts.scheme == "https" || host == "localhost" || host == "127.0.0.1"
    else { return false }
    if let port = parts.port, !(1...65_535).contains(port) { return false }
    return true
  }

  public static func isSameOriginBase(_ base: String, under origin: String) -> Bool {
    guard base.hasPrefix(origin + "/"), base.utf16.count <= 2_048,
      let parts = URLComponents(string: base, encodingInvalidCharacters: false),
      let url = parts.url, url.absoluteString == base,
      url.query == nil, url.fragment == nil,
      url.user(percentEncoded: true) == nil, url.password(percentEncoded: true) == nil,
      !url.path.contains("//"), !url.path.contains(".."), !url.path.contains("%")
    else { return false }
    return !url.path.isEmpty
  }

  public static func articleURL(_ value: String) -> URL? {
    guard value.utf16.count <= maxLinkBytes,
      let parts = URLComponents(string: value), let url = parts.url,
      ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
      let host = url.host(), !host.isEmpty,
      url.user(percentEncoded: true) == nil, url.password(percentEncoded: true) == nil
    else { return nil }
    return url
  }

  private static let maxLinkBytes = EffectShareConstants.maxLinkBytes
}

public struct ShareOutboxItem: Codable, Equatable, Sendable, Identifiable {
  public enum Kind: String, Codable, Sendable {
    case link
    case document
  }

  public let id: UUID
  public let kind: Kind
  public let accountKey: String
  public let createdAt: Date
  public let url: String?
  public let title: String?
  public let html: String?
  public let text: String?
  public let fileName: String?
  public let format: String?
  public let chunkCount: Int?
  public var leaseUntil: Date?
  public var problem: String?

  public init(
    id: UUID = UUID(), kind: Kind, accountKey: String, createdAt: Date = Date(),
    url: String? = nil, title: String? = nil, html: String? = nil,
    text: String? = nil, fileName: String? = nil, format: String? = nil,
    chunkCount: Int? = nil, leaseUntil: Date? = nil, problem: String? = nil
  ) {
    self.id = id
    self.kind = kind
    self.accountKey = accountKey
    self.createdAt = createdAt
    self.url = url
    self.title = title
    self.html = html
    self.text = text
    self.fileName = fileName
    self.format = format
    self.chunkCount = chunkCount
    self.leaseUntil = leaseUntil
    self.problem = problem
  }
}

public enum ShareDeliveryOutcome: String, Sendable {
  case saved
  case importing
  case queued
  case rejected
}

public struct ShareDeliveryReport: Equatable, Sendable {
  public let itemId: UUID
  public let kind: ShareOutboxItem.Kind
  public let outcome: ShareDeliveryOutcome
  public let articleId: String?
  public let importId: String?
  public let message: String?

  public init(
    itemId: UUID, kind: ShareOutboxItem.Kind, outcome: ShareDeliveryOutcome,
    articleId: String? = nil, importId: String? = nil, message: String? = nil
  ) {
    self.itemId = itemId
    self.kind = kind
    self.outcome = outcome
    self.articleId = articleId
    self.importId = importId
    self.message = message
  }

  public var dictionary: [String: Any] {
    var reply: [String: Any] = [
      "itemId": itemId.uuidString, "kind": kind.rawValue, "outcome": outcome.rawValue,
    ]
    if let articleId { reply["articleId"] = articleId }
    if let importId { reply["importId"] = importId }
    if let message { reply["message"] = message }
    return reply
  }
}
