import Observation
import SwiftUI

struct DeskPalette: Equatable {
  let page, surface, ink, soft, muted, pencil, track: UInt32

  static let paper = DeskPalette(
    page: 0xFAF8F5, surface: 0xFFFFFF, ink: 0x201D1B, soft: 0x3B3733, muted: 0x70675F,
    pencil: 0x5E5751, track: 0x201D1B)
  static let sepia = DeskPalette(
    page: 0xF3EAD8, surface: 0xFAF4E8, ink: 0x4A3B2A, soft: 0x5A4A38, muted: 0x75634E,
    pencil: 0x67563F, track: 0x4A3B2A)
  static let snow = DeskPalette(
    page: 0xFFFFFF, surface: 0xF6F6F6, ink: 0x1A1A1A, soft: 0x383838, muted: 0x6B6B6B,
    pencil: 0x595959, track: 0x1A1A1A)
  static let dusk = DeskPalette(
    page: 0x34302C, surface: 0x403B36, ink: 0xF1ECE6, soft: 0xDED7CF, muted: 0xB8AEA4,
    pencil: 0xCBC2B8, track: 0x9A8D80)
  static let night = DeskPalette(
    page: 0x201D1B, surface: 0x2A2623, ink: 0xF3F1EF, soft: 0xDCD7D2, muted: 0xA3968C,
    pencil: 0xBDB3AA, track: 0x8A7D72)
  static let midnight = DeskPalette(
    page: 0x0E1014, surface: 0x191C22, ink: 0xDDE1E8, soft: 0xC5CAD4, muted: 0x8F96A3,
    pencil: 0xA9B0BC, track: 0x78808E)
}

enum DeskTheme: String, CaseIterable, Identifiable {
  case auto, paper, sepia, snow, dusk, night, ink
  var id: Self { self }
  var label: String { rawValue.capitalized }

  var palette: DeskPalette? {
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

  var scheme: ColorScheme? {
    switch self {
    case .auto: nil
    case .paper, .sepia, .snow: .light
    case .dusk, .night, .ink: .dark
    }
  }
}

@Observable final class DeskLook {
  static let shared = DeskLook()
  static let key = "deskTheme"
  @ObservationIgnored private let preferences: UserDefaults
  @ObservationIgnored private let vault: DeskVault

  var theme: DeskTheme {
    didSet { preferences.set(theme.rawValue, forKey: Self.key) }
  }

  init(_ preferences: UserDefaults = .standard, vault: DeskVault = DeskVault(key: "theme")) {
    self.preferences = preferences
    self.vault = vault
    theme =
      preferences.string(forKey: Self.key).flatMap(DeskTheme.init)
      ?? (preferences.bool(forKey: "warm") ? .sepia : .auto)
  }

  func share() throws -> Bool {
    let choice = Data(theme.rawValue.utf8)
    guard vault.read() != choice else { return false }
    try vault.write(choice)
    return true
  }

  func follow() {
    guard let choice = vault.read().flatMap({ String(data: $0, encoding: .utf8) }),
      let shared = DeskTheme(rawValue: choice), shared != theme
    else { return }
    theme = shared
  }
}

enum DeskColor {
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
  static var loud: Color {
    Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? shade(0xE8A596) : shade(0x9C3B2A) })
  }

  private static func color(_ part: KeyPath<DeskPalette, UInt32>) -> Color {
    if let palette = DeskLook.shared.theme.palette {
      return Color(uiColor: shade(palette[keyPath: part]))
    }
    return Color(
      uiColor: UIColor { traits in
        let palette = traits.userInterfaceStyle == .dark ? DeskPalette.night : .paper
        return shade(palette[keyPath: part])
      })
  }

  private static func shade(_ hex: UInt32) -> UIColor {
    UIColor(
      red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
  }
}
