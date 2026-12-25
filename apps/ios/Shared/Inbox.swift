import Foundation
import Security

enum Inbox {
  static var accessGroup: String {
    (Bundle.main.object(forInfoDictionaryKey: "InboxKeychainGroup") as? String)
      ?? "WAVMJLFY95.xyz.planetaryescape.Marginalia.inbox"
  }

  static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: accessGroup,
      kSecAttrService as String: "xyz.planetaryescape.Marginalia.links",
    ]
  }

  static func save(_ url: URL) throws {
    var item = query
    item[kSecAttrAccount as String] = url.absoluteString
    item[kSecValueData as String] = Data(url.absoluteString.utf8)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess || status == errSecDuplicateItem else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }

  static func links() throws -> [URL] {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitAll
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let data = result as? [Data] else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    return data.compactMap { URL(string: String(decoding: $0, as: UTF8.self)) }
  }

  static func remove(_ url: URL) throws {
    var item = query
    item[kSecAttrAccount as String] = url.absoluteString
    let status = SecItemDelete(item as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}

extension URL {
  var isArticle: Bool {
    ["http", "https"].contains(scheme?.lowercased()) && host != nil && user == nil
      && password == nil
  }
}
