import Foundation
import React
import Security
import WidgetKit

@objc(LyridGlance)
public final class LyridGlance: NSObject, RCTBridgeModule {
  private static let service = "xyz.planetaryescape.lyrid.effectui.glance"
  private static let queue = DispatchQueue(
    label: "xyz.planetaryescape.lyrid.effectui.glance")

  public static func moduleName() -> String! { "LyridGlance" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc public var methodQueue: DispatchQueue { Self.queue }

  private struct Vault {
    let client: SharedKeychainClient
    let key: String

    var query: [String: Any] {
      [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: LyridGlance.service,
        kSecAttrAccount as String: key,
        kSecAttrSynchronizable as String: false,
      ]
    }

    func read() -> Data? {
      var request = query
      request[kSecReturnData as String] = true
      request[kSecMatchLimit as String] = kSecMatchLimitOne
      let (status, data) = client.copyMatching(request)
      return status == errSecSuccess ? data : nil
    }

    func write(_ data: Data) throws {
      let attributes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      ]
      let status = client.update(query, attributes: attributes)
      if status == errSecSuccess { return }
      guard status == errSecItemNotFound else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
      }
      var addition = query
      addition.merge(attributes) { _, value in value }
      let added = client.add(addition)
      guard added == errSecSuccess else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(added))
      }
    }
  }

  private static func vault(_ key: String) -> Vault? {
    guard let group = EffectShareConstants.keychainGroup else { return nil }
    return Vault(client: SharedKeychainClient(accessGroup: group), key: key)
  }

  @objc(readGlance:reject:)
  public func readGlance(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let vault = Self.vault("desk") else {
      resolve(nil)
      return
    }
    resolve(vault.read().map { String(decoding: $0, as: UTF8.self) })
  }

  @objc(writeGlance:resolve:reject:)
  public func writeGlance(
    _ json: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let vault = Self.vault("desk") else {
      reject("unavailable", "Widget glance storage is unavailable", nil)
      return
    }
    do {
      try vault.write(Data(json.utf8))
      if let theme = UserDefaults.standard.string(forKey: "deskTheme"),
        let themeVault = Self.vault("theme")
      {
        let shared = Data(theme.utf8)
        if themeVault.read() != shared { try themeVault.write(shared) }
      }
      resolve(["version": 1, "kind": "saved"])
    } catch {
      reject("unavailable", "Widget glance could not be saved", error)
    }
  }

  @objc(refreshWidgets:reject:)
  public func refreshWidgets(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    WidgetCenter.shared.reloadAllTimelines()
    resolve(["version": 1, "kind": "refreshed"])
  }
}
