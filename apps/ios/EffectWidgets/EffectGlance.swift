import Foundation
import Security
import SwiftUI

struct EffectGlance: Codable, Equatable, Sendable {
  struct Piece: Codable, Equatable, Sendable {
    let id: String
    let title: String
    let source: String
    let minutes: Int
    let progress: Double
  }

  var current: Piece?

  private static let vault = EffectGlanceVault(key: "desk")

  static func read() -> EffectGlance {
    vault.read().flatMap { try? JSONDecoder().decode(EffectGlance.self, from: $0) } ?? EffectGlance()
  }
}

struct EffectGlanceVault: Sendable {
  let key: String
  let service = "xyz.planetaryescape.lyrid.effectui.glance"

  private static var accessGroup: String? {
    for key in ["GlanceKeychainGroup", "ShareKeychainGroup", "ShareAppKeychainGroup"] {
      if let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
        !value.isEmpty, !value.contains("$(")
      {
        return value
      }
    }
    return nil
  }

  private var query: [String: Any]? {
    guard let group = Self.accessGroup else { return nil }
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: group,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
      kSecAttrSynchronizable as String: false,
    ]
  }

  func read() -> Data? {
    guard var request = query else { return nil }
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess else { return nil }
    return result as? Data
  }
}

enum EffectGlanceLink {
  static let scheme = "lyrid-effect"
  static let desk = url(host: "desk")
  static let resume = url(host: "resume")
  static let listen = url(host: "listen")

  static func time(_ minutes: Int) -> URL {
    url(host: "desk", query: [URLQueryItem(name: "minutes", value: String(minutes))])
  }

  static func story(_ id: String) -> URL {
    var parts = URLComponents()
    parts.scheme = scheme
    parts.host = "story"
    let encoded =
      id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)?
      .replacingOccurrences(of: "/", with: "%2F") ?? id
    parts.percentEncodedPath = "/" + encoded
    return parts.url ?? URL(fileURLWithPath: "/")
  }

  private static func url(host: String, query: [URLQueryItem] = []) -> URL {
    var parts = URLComponents()
    parts.scheme = scheme
    parts.host = host
    if !query.isEmpty { parts.queryItems = query }
    return parts.url ?? URL(fileURLWithPath: "/")
  }
}

struct EffectGlancePalette: Equatable {
  let page, surface, ink, soft, muted, pencil, track: UInt32

  static let paper = EffectGlancePalette(
    page: 0xFAF8F5, surface: 0xFFFFFF, ink: 0x201D1B, soft: 0x3B3733, muted: 0x70675F,
    pencil: 0x5E5751, track: 0x201D1B)
  static let sepia = EffectGlancePalette(
    page: 0xF3EAD8, surface: 0xFAF4E8, ink: 0x4A3B2A, soft: 0x5A4A38, muted: 0x75634E,
    pencil: 0x67563F, track: 0x4A3B2A)
  static let snow = EffectGlancePalette(
    page: 0xFFFFFF, surface: 0xF6F6F6, ink: 0x1A1A1A, soft: 0x383838, muted: 0x6B6B6B,
    pencil: 0x595959, track: 0x1A1A1A)
  static let dusk = EffectGlancePalette(
    page: 0x34302C, surface: 0x403B36, ink: 0xF1ECE6, soft: 0xDED7CF, muted: 0xB8AEA4,
    pencil: 0xCBC2B8, track: 0x9A8D80)
  static let night = EffectGlancePalette(
    page: 0x201D1B, surface: 0x2A2623, ink: 0xF3F1EF, soft: 0xDCD7D2, muted: 0xA3968C,
    pencil: 0xBDB3AA, track: 0x8A7D72)
  static let midnight = EffectGlancePalette(
    page: 0x0E1014, surface: 0x191C22, ink: 0xDDE1E8, soft: 0xC5CAD4, muted: 0x8F96A3,
    pencil: 0xA9B0BC, track: 0x78808E)
}

enum EffectGlanceTheme: String, CaseIterable {
  case auto, paper, sepia, snow, dusk, night, ink

  var palette: EffectGlancePalette? {
    switch self {
    case .auto: nil
    case .paper: .paper
    case .sepia: .sepia
    case .snow: .snow
    case .dusk: .dusk
    case .night: .night
    case .ink: .midnight
    }
  }
}

final class EffectGlanceLook {
  static let shared = EffectGlanceLook()
  private let vault = EffectGlanceVault(key: "theme")
  var theme: EffectGlanceTheme = .auto

  private init() {}

  func follow() {
    guard let choice = vault.read().flatMap({ String(data: $0, encoding: .utf8) }),
      let shared = EffectGlanceTheme(rawValue: choice), shared != theme
    else { return }
    theme = shared
  }
}

enum EffectGlanceColor {
  static var page: Color { color(\.page) }
  static var surface: Color { color(\.surface) }
  static var ink: Color { color(\.ink) }
  static var soft: Color { color(\.soft) }
  static var muted: Color { color(\.muted) }
  static var pencil: Color { color(\.pencil) }
  static var track: Color { color(\.track) }
  static var rule: Color { ink.opacity(0.2) }
  static var chip: Color { ink.opacity(0.06) }
  static var lit: Color { ink.opacity(0.1) }

  private static func color(_ part: KeyPath<EffectGlancePalette, UInt32>) -> Color {
    if let palette = EffectGlanceLook.shared.theme.palette {
      return Color(uiColor: shade(palette[keyPath: part]))
    }
    return Color(
      uiColor: UIColor { traits in
        let palette = traits.userInterfaceStyle == .dark ? EffectGlancePalette.night : .paper
        return shade(palette[keyPath: part])
      })
  }

  private static func shade(_ hex: UInt32) -> UIColor {
    UIColor(
      red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
  }
}
