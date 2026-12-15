import Foundation
import Security

struct PlanState: Codable {
  var profiles = [PlanProfile]()
  var selected: String?
  var welcomed = false
  var active: PlanProfile? { profiles.first { $0.id == selected } }

  mutating func put(_ profile: PlanProfile) {
    if let i = profiles.firstIndex(where: { $0.id == profile.id }) {
      profiles[i] = profile
    } else {
      profiles.append(profile)
    }
  }
}

struct PlanVault {
  private let reader: String
  private static let installer = "install"

  init(reader: String?) {
    self.reader = reader.map { "reader." + $0 } ?? "private"
  }

  private static func query(_ key: String) throws -> [String: Any] {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "PlanKeychainGroup") as? String,
      group.hasSuffix(".xyz.planetaryescape.Marginalia")
    else { throw PlanFailure.keychain }
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: group,
      kSecAttrService as String: "xyz.planetaryescape.Marginalia.plan",
      kSecAttrAccount as String: key,
      kSecAttrSynchronizable as String: false,
    ]
  }

  private static func read<T: Decodable>(_ key: String) throws -> T? {
    var query = try query(key)
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data,
      let value = try? JSONDecoder().decode(T.self, from: data)
    else { throw PlanFailure.keychain }
    return value
  }

  private static func save<T: Encodable>(_ value: T, as key: String) throws {
    var query = try query(key)
    let changes: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(value),
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    let status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if status == errSecSuccess { return }
    guard status == errSecItemNotFound else { throw PlanFailure.keychain }
    query.merge(changes) { _, value in value }
    guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else {
      throw PlanFailure.keychain
    }
  }

  static func host() throws -> String {
    if let existing: String = try read(installer) { return existing }
    let issued = "urn:uuid:" + UUID().uuidString.lowercased()
    try save(issued, as: installer)
    return issued
  }

  func read() throws -> PlanState { try Self.read(reader) ?? PlanState() }
  func write(_ state: PlanState) throws { try Self.save(state, as: reader) }
  func remove() throws {
    let status = SecItemDelete(try Self.query(reader) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw PlanFailure.keychain
    }
  }
}
