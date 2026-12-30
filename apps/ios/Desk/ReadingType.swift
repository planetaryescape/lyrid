import SwiftUI
import UIKit

enum Typeface: String, CaseIterable, Identifiable {
  case serif, book, sans, legible
  var id: Self { self }
  var label: String { rawValue.capitalized }

  func font(_ size: CGFloat, bold: Bool = false, italic: Bool = false) -> UIFont {
    let system = UIFont.systemFont(ofSize: size, weight: bold ? .bold : .regular).fontDescriptor
    let upright: UIFontDescriptor =
      switch self {
      case .serif: system.withDesign(.serif) ?? system
      case .sans: system
      case .book:
        UIFontDescriptor(name: bold ? "Literata-Regular_Bold" : "Literata-Regular", size: size)
      case .legible:
        UIFontDescriptor(
          name: bold ? "AtkinsonHyperlegible-Bold" : "AtkinsonHyperlegible-Regular", size: size)
      }
    guard italic else { return UIFont(descriptor: upright, size: size) }
    let slanted: UIFontDescriptor =
      switch self {
      case .serif, .sans:
        upright.withSymbolicTraits(upright.symbolicTraits.union(.traitItalic)) ?? upright
      case .book:
        UIFontDescriptor(name: bold ? "Literata-Italic_Bold-Italic" : "Literata-Italic", size: size)
      case .legible:
        UIFontDescriptor(
          name: bold ? "AtkinsonHyperlegible-BoldItalic" : "AtkinsonHyperlegible-Italic",
          size: size)
      }
    return UIFont(descriptor: slanted, size: size)
  }
}

enum DropCap: String, CaseIterable, Identifiable {
  case off, text, ornate, gothic
  var id: Self { self }
  var label: String { rawValue.capitalized }

  func font(_ size: CGFloat, face: Typeface) -> UIFont {
    switch self {
    case .off, .text: face.font(size)
    case .ornate: UIFont(name: "CinzelDecorative-Bold", size: size) ?? face.font(size, bold: true)
    case .gothic: UIFont(name: "UnifrakturMaguntia", size: size) ?? face.font(size)
    }
  }
}

struct TypeChoice: Codable, Equatable, Hashable {
  var face = Typeface.serif
  var scale = 1.0
  var spacing = 0.32
  var width = 660.0
  var justified = false
  var indented = false
  var dropCap = DropCap.text
  var dropLines = 3
}

extension Typeface: Codable {}
extension DropCap: Codable {}

@Observable final class ReadingType {
  static let shared = ReadingType()
  static let key = "readingType"
  static let scales = 0.8...1.6
  @ObservationIgnored private let preferences: UserDefaults

  var choice: TypeChoice {
    didSet { preferences.set(try? JSONEncoder().encode(choice), forKey: Self.key) }
  }

  init(_ preferences: UserDefaults = .standard) {
    self.preferences = preferences
    let saved = preferences.data(forKey: Self.key).flatMap {
      try? JSONDecoder().decode(TypeChoice.self, from: $0)
    }
    choice = saved ?? Self.earlier(preferences)
  }

  private static func earlier(_ preferences: UserDefaults) -> TypeChoice {
    var choice = TypeChoice()
    if preferences.object(forKey: "serif") as? Bool == false { choice.face = .sans }
    if let scale = preferences.object(forKey: "scale") as? Double {
      choice.scale = min(max(scale, scales.lowerBound), scales.upperBound)
    }
    if let spacing = preferences.object(forKey: "readerSpacing") as? Double {
      choice.spacing = spacing
    }
    if let width = preferences.object(forKey: "readerWidth") as? Double { choice.width = width }
    choice.justified = preferences.bool(forKey: "readerJustify")
    return choice
  }

  func reset() { choice = TypeChoice() }
}
