import Foundation
import Security

public struct SharedKeychainClient: PrivateSessionKeychainClient, Sendable {
  public let accessGroup: String

  public init(accessGroup: String) {
    self.accessGroup = accessGroup
  }

  private func scoped(_ query: [String: Any]) -> [String: Any] {
    var scoped = query
    scoped[kSecAttrAccessGroup as String] = accessGroup
    return scoped
  }

  public func copyMatching(_ query: [String: Any]) -> (OSStatus, Data?) {
    var result: CFTypeRef?
    let status = SecItemCopyMatching(scoped(query) as CFDictionary, &result)
    return (status, result as? Data)
  }

  public func add(_ attributes: [String: Any]) -> OSStatus {
    SecItemAdd(scoped(attributes) as CFDictionary, nil)
  }

  public func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus {
    SecItemUpdate(scoped(query) as CFDictionary, attributes as CFDictionary)
  }

  public func delete(_ query: [String: Any]) -> OSStatus {
    SecItemDelete(scoped(query) as CFDictionary)
  }
}

public enum EffectShareAccount {
  private static func query() -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: EffectShareConstants.accountService,
      kSecAttrAccount as String: EffectShareConstants.accountName,
      kSecAttrSynchronizable as String: false,
    ]
  }

  public static func current() -> ShareAccountSnapshot? {
    guard let group = EffectShareConstants.keychainGroup else { return nil }
    let client = SharedKeychainClient(accessGroup: group)
    var request = query()
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    let (status, data) = client.copyMatching(request)
    guard status == errSecSuccess, let data,
      let snapshot = try? JSONDecoder().decode(ShareAccountSnapshot.self, from: data),
      (try? snapshot.validate()) != nil
    else { return nil }
    return snapshot
  }

  public static func save(_ snapshot: ShareAccountSnapshot) throws {
    try snapshot.validate()
    guard let group = EffectShareConstants.keychainGroup else {
      throw EffectShareError.unavailable
    }
    let client = SharedKeychainClient(accessGroup: group)
    guard let data = try? JSONEncoder().encode(snapshot) else {
      throw EffectShareError.unavailable
    }
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = client.update(query(), attributes: attributes)
    if status == errSecItemNotFound {
      var addition = query()
      addition.merge(attributes) { _, value in value }
      guard client.add(addition) == errSecSuccess else {
        throw EffectShareError.unavailable
      }
    } else if status != errSecSuccess {
      throw EffectShareError.unavailable
    }
  }

  public static func clear(
    serverOrigin: String, authUserId: String, readerId: String
  ) {
    guard let current = current() else { return }
    guard current.serverOrigin == serverOrigin, current.authUserId == authUserId,
      current.readerId == readerId, let group = EffectShareConstants.keychainGroup
    else { return }
    let client = SharedKeychainClient(accessGroup: group)
    _ = client.delete(query())
  }

  public static func clearAll() {
    guard let group = EffectShareConstants.keychainGroup else { return }
    let client = SharedKeychainClient(accessGroup: group)
    _ = client.delete(query())
  }
}
