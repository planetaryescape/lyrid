import Foundation
import Security

struct DeskVault: Sendable {
  let key: String
  var service = "xyz.planetaryescape.Marginalia.glance"

  private static var accessGroup: String {
    (Bundle.main.object(forInfoDictionaryKey: "InboxKeychainGroup") as? String)
      ?? "WAVMJLFY95.xyz.planetaryescape.Marginalia.inbox"
  }

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: Self.accessGroup,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
  }

  func read() -> Data? {
    var request = query
    request[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess else { return nil }
    return result as? Data
  }

  func write(_ data: Data) throws {
    let update = SecItemUpdate(
      query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if update == errSecSuccess { return }
    guard update == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(update))
    }
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}
