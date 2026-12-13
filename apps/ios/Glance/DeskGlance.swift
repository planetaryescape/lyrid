import Foundation
import Security

struct DeskGlance: Codable, Equatable, Sendable {
  struct Piece: Codable, Equatable, Sendable {
    let id: UUID
    let title: String
    let source: String
    let minutes: Int
    let progress: Double
  }

  var current: Piece?

  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrAccessGroup as String: "WAVMJLFY95.xyz.planetaryescape.Marginalia.inbox",
    kSecAttrService as String: "xyz.planetaryescape.Marginalia.glance",
    kSecAttrAccount as String: "desk",
  ]

  static func read() -> DeskGlance {
    var request = query
    request[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data,
      let glance = try? JSONDecoder().decode(DeskGlance.self, from: data)
    else { return DeskGlance() }
    return glance
  }

  func write() throws {
    let data = try JSONEncoder().encode(self)
    let update = SecItemUpdate(
      Self.query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if update == errSecSuccess { return }
    guard update == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(update))
    }
    var item = Self.query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}
