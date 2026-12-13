import SwiftUI

enum DeskColor {
  static let page = pair(0xFAF8F5, 0x201D1B)
  static let surface = pair(0xFFFFFF, 0x2A2623)
  static let ink = pair(0x201D1B, 0xF3F1EF)
  static let soft = pair(0x3B3733, 0xDCD7D2)
  static let muted = pair(0x70675F, 0xA3968C)
  static let pencil = pair(0x5E5751, 0xBDB3AA)
  static let track = pair(0x201D1B, 0x8A7D72)
  static let rule = ink.opacity(0.2)
  static let chip = ink.opacity(0.06)

  private static func pair(_ paper: UInt32, _ night: UInt32) -> Color {
    Color(
      uiColor: UIColor { traits in
        let hex = traits.userInterfaceStyle == .dark ? night : paper
        return UIColor(
          red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
          blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
      })
  }
}
