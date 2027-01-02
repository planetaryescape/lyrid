import UIKit

enum ParagraphBlock: Equatable, Hashable, Sendable {
  case body
  case heading(level: Int)
  case quote
  case item(marker: String, depth: Int)
  case code
  case caption
  case cell(row: Int, column: Int, header: Bool)
}

struct ParagraphSpan: Equatable, Hashable, Sendable {
  let start: Int
  let length: Int
  let bold: Bool
  let italic: Bool
  let code: Bool
  let struck: Bool
  let raised: Bool
  let lowered: Bool
  let link: String?
}

enum ParagraphMarkKind: String, Equatable, Hashable, Sendable {
  case highlight
  case underline
}

struct ParagraphMark: Equatable, Hashable, Sendable {
  let start: Int
  let length: Int
  let kind: ParagraphMarkKind
  let color: String
}

enum ParagraphTheme: String, Equatable, Hashable, Sendable {
  case auto
  case paper
  case sepia
  case snow
  case dusk
  case night
  case ink
}

enum ParagraphTypeface: String, Equatable, Hashable, Sendable {
  case serif
  case book
  case sans
  case legible
}

struct ParagraphRenderConfig: Equatable, Hashable, Sendable {
  let text: String
  let block: ParagraphBlock
  let spans: [ParagraphSpan]
  let marks: [ParagraphMark]
  let wash: Bool
  let theme: ParagraphTheme
  let typeface: ParagraphTypeface
  let fontSize: CGFloat
  let lineSpacing: CGFloat
  let justified: Bool
  let indented: Bool
  var dropCap = "off"
  var dropLines = 3

  var initial: Character? {
    guard dropCap != "off", block == .body, text.utf16.count > 40, let first = text.first,
      first.isLetter
    else { return nil }
    return first
  }

  static let empty = ParagraphRenderConfig(
    text: "",
    block: .body,
    spans: [],
    marks: [],
    wash: false,
    theme: .auto,
    typeface: .serif,
    fontSize: 18,
    lineSpacing: 0.32,
    justified: false,
    indented: false
  )
}

public enum ParagraphTypesetter {
  private struct Palette {
    let ink: UInt32
    let soft: UInt32
    let muted: UInt32

    static let paper = Palette(ink: 0x201D1B, soft: 0x3B3733, muted: 0x70675F)
    static let sepia = Palette(ink: 0x4A3B2A, soft: 0x5A4A38, muted: 0x75634E)
    static let snow = Palette(ink: 0x1A1A1A, soft: 0x383838, muted: 0x6B6B6B)
    static let dusk = Palette(ink: 0xF1ECE6, soft: 0xDED7CF, muted: 0xB8AEA4)
    static let night = Palette(ink: 0xF3F1EF, soft: 0xDCD7D2, muted: 0xA3968C)
    static let ink = Palette(ink: 0xDDE1E8, soft: 0xC5CAD4, muted: 0x8F96A3)
  }

  /// Validates a half-open UTF-16 range so it stays within bounds and never splits a surrogate pair.
  public static func validatedUTF16Range(location: Int, length: Int, in text: String) -> NSRange? {
    let utf16 = text.utf16
    let total = utf16.count
    guard location >= 0, length >= 0, location <= total, length <= total - location else {
      return nil
    }
    let end = location + length
    if splitsSurrogatePair(in: utf16, at: location) || splitsSurrogatePair(in: utf16, at: end) {
      return nil
    }
    return NSRange(location: location, length: length)
  }

  private static func splitsSurrogatePair(in utf16: String.UTF16View, at offset: Int) -> Bool {
    guard offset > 0, offset < utf16.count else { return false }
    let prev = utf16[utf16.index(utf16.startIndex, offsetBy: offset - 1)]
    let next = utf16[utf16.index(utf16.startIndex, offsetBy: offset)]
    return (0xD800...0xDBFF).contains(prev) && (0xDC00...0xDFFF).contains(next)
  }

  /// Accepts only `http`, `https`, and `mailto` URLs free of ASCII control characters.
  public static func safeLinkURL(_ raw: String) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed == raw else { return nil }
    for scalar in raw.unicodeScalars where scalar.value <= 0x1F || scalar.value == 0x7F {
      return nil
    }
    guard let components = URLComponents(string: raw),
      let scheme = components.scheme?.lowercased(),
      let url = components.url
    else { return nil }
    switch scheme {
    case "http", "https":
      guard let host = components.host, !host.isEmpty else { return nil }
      return url
    case "mailto":
      guard !components.path.isEmpty else { return nil }
      return url
    default:
      return nil
    }
  }

  static func mutedColor(for theme: ParagraphTheme) -> UIColor {
    color(for: theme, \.muted)
  }

  static func markTint(_ name: String, for theme: ParagraphTheme) -> UIColor {
    switch name {
    case "green":
      themedHex(theme: theme, light: 0x78C870, lightAlpha: 0.4, dark: 0x78C870, darkAlpha: 0.26)
    case "blue":
      themedHex(theme: theme, light: 0x6EA5F0, lightAlpha: 0.38, dark: 0x6EA5F0, darkAlpha: 0.28)
    case "pink":
      themedHex(theme: theme, light: 0xF082B4, lightAlpha: 0.36, dark: 0xF082B4, darkAlpha: 0.26)
    case "purple":
      themedHex(theme: theme, light: 0xAA82DC, lightAlpha: 0.36, dark: 0xAA82DC, darkAlpha: 0.26)
    case "cobalt":
      themedHex(theme: theme, light: 0x3B63D9, lightAlpha: 1, dark: 0x7D9CF5, darkAlpha: 1)
    case "vermilion":
      themedHex(theme: theme, light: 0xD1492B, lightAlpha: 1, dark: 0xEC7556, darkAlpha: 1)
    case "forest":
      themedHex(theme: theme, light: 0x2F7D47, lightAlpha: 1, dark: 0x62B07A, darkAlpha: 1)
    case "graphite":
      themedHex(theme: theme, light: 0x555555, lightAlpha: 1, dark: 0xB5B0AB, darkAlpha: 1)
    default:
      themedHex(theme: theme, light: 0xF6CD48, lightAlpha: 0.45, dark: 0xF6CD48, darkAlpha: 0.26)
    }
  }

  static func attributedString(
    for config: ParagraphRenderConfig,
    traitCollection: UITraitCollection
  ) -> NSAttributedString {
    let baseSize = max(8, min(config.fontSize, 72))
    let scaledSize = UIFontMetrics(forTextStyle: .body).scaledValue(
      for: baseSize,
      compatibleWith: traitCollection
    )
    let blockScale = scale(for: config.block)
    let baseFont = resolveFont(
      typeface: config.typeface,
      block: config.block,
      size: scaledSize,
      scale: blockScale,
      bold: false,
      italic: false,
      code: false,
      raisedOrLowered: false,
      legibilityWeight: traitCollection.legibilityWeight
    )
    let baseColor = foregroundColor(for: config.block, theme: config.theme)
    let paragraphStyle = makeParagraphStyle(
      config: config,
      scaledSize: scaledSize,
      scale: blockScale
    )
    let whole = NSRange(location: 0, length: config.text.utf16.count)
    let body = NSMutableAttributedString(
      string: config.text,
      attributes: [
        .font: baseFont,
        .foregroundColor: baseColor,
        .paragraphStyle: paragraphStyle,
      ]
    )

    for span in config.spans {
      guard span.length > 0,
        let range = validatedUTF16Range(location: span.start, length: span.length, in: config.text)
      else { continue }
      var attrs: [NSAttributedString.Key: Any] = [
        .font: resolveFont(
          typeface: config.typeface,
          block: config.block,
          size: scaledSize,
          scale: blockScale,
          bold: span.bold,
          italic: span.italic,
          code: span.code,
          raisedOrLowered: span.raised || span.lowered,
          legibilityWeight: traitCollection.legibilityWeight
        )
      ]
      if span.code && config.block != .code {
        attrs[.backgroundColor] = color(for: config.theme, \.ink).withAlphaComponent(0.06)
      }
      if span.struck {
        attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
      }
      if span.raised {
        attrs[.baselineOffset] = scaledSize * blockScale * 0.32
      } else if span.lowered {
        attrs[.baselineOffset] = -scaledSize * blockScale * 0.14
      }
      if let linkRaw = span.link, let url = safeLinkURL(linkRaw) {
        attrs[.link] = url
        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      body.addAttributes(attrs, range: range)
    }

    if config.wash && whole.length > 0 {
      body.addAttribute(.backgroundColor, value: markTint("yellow", for: config.theme), range: whole)
    }

    for mark in config.marks {
      guard mark.length > 0,
        let range = validatedUTF16Range(location: mark.start, length: mark.length, in: config.text)
      else { continue }
      let tint = markTint(mark.color, for: config.theme)
      switch mark.kind {
      case .highlight:
        body.addAttribute(.backgroundColor, value: tint, range: range)
      case .underline:
        body.addAttributes(
          [
            .underlineStyle: NSUnderlineStyle.single.rawValue,
            .underlineColor: tint,
          ],
          range: range
        )
      }
    }

    if let initial = config.initial {
      body.addAttributes(
        [.font: UIFont.systemFont(ofSize: 0.1), .foregroundColor: UIColor.clear],
        range: NSRange(location: 0, length: String(initial).utf16.count))
    }

    return body
  }

  static func initialFont(for config: ParagraphRenderConfig, size: CGFloat) -> UIFont {
    let named: String? =
      switch config.dropCap {
      case "ornate": "CinzelDecorative-Bold"
      case "gothic": "UnifrakturMaguntia"
      default: nil
      }
    if let named, let font = UIFont(name: named, size: size) { return font }
    return resolveFont(
      typeface: config.typeface, block: .body, size: size, scale: 1,
      bold: config.dropCap == "ornate", italic: false, code: false, raisedOrLowered: false,
      legibilityWeight: .regular)
  }

  static func inkColor(for theme: ParagraphTheme) -> UIColor {
    color(for: theme, \.ink)
  }

  private static func scale(for block: ParagraphBlock) -> CGFloat {
    switch block {
    case .heading(let level):
      let scales: [CGFloat] = [1.5, 1.35, 1.2, 1.1, 1.0, 1.0]
      return scales[min(max(level, 1), 6) - 1]
    case .caption:
      return 0.8
    case .code, .cell:
      return 0.86
    case .body, .quote, .item:
      return 1.0
    }
  }

  private static func foregroundColor(for block: ParagraphBlock, theme: ParagraphTheme) -> UIColor {
    switch block {
    case .caption:
      return color(for: theme, \.muted)
    case .quote:
      return color(for: theme, \.soft)
    case .body, .heading, .item, .code, .cell:
      return color(for: theme, \.ink)
    }
  }

  private static func resolveFont(
    typeface: ParagraphTypeface,
    block: ParagraphBlock,
    size: CGFloat,
    scale: CGFloat,
    bold: Bool,
    italic: Bool,
    code: Bool,
    raisedOrLowered: Bool,
    legibilityWeight: UILegibilityWeight
  ) -> UIFont {
    let height = size * scale * (raisedOrLowered ? 0.7 : 1.0)
    let prefersBold = legibilityWeight == .bold
    if code || block == .code {
      let weight: UIFont.Weight =
        switch (bold, prefersBold) {
        case (true, true): .bold
        case (true, false), (false, true): .semibold
        case (false, false): .regular
        }
      return .monospacedSystemFont(ofSize: height * 0.94, weight: weight)
    }
    var resolvedBold = bold
    var resolvedItalic = italic
    switch block {
    case .heading:
      resolvedBold = true
    case .cell(_, _, let header):
      resolvedBold = resolvedBold || header
    case .quote:
      resolvedItalic.toggle()
    case .body, .item, .code, .caption:
      break
    }
    let fontWeight: UIFont.Weight =
      switch (resolvedBold, prefersBold) {
      case (true, true): .heavy
      case (true, false): .bold
      case (false, true): .semibold
      case (false, false): .regular
      }
    let baseDescriptor = UIFont.systemFont(
      ofSize: height,
      weight: fontWeight
    ).fontDescriptor
    let heavy = resolvedBold || prefersBold
    let name: String? =
      switch (typeface, resolvedItalic) {
      case (.serif, _), (.sans, _): nil
      case (.book, false): heavy ? "Literata-Regular_Bold" : "Literata-Regular"
      case (.book, true): heavy ? "Literata-Italic_Bold-Italic" : "Literata-Italic"
      case (.legible, false):
        heavy ? "AtkinsonHyperlegible-Bold" : "AtkinsonHyperlegible-Regular"
      case (.legible, true):
        heavy ? "AtkinsonHyperlegible-BoldItalic" : "AtkinsonHyperlegible-Italic"
      }
    if let name {
      return UIFont(descriptor: UIFontDescriptor(name: name, size: height), size: height)
    }
    let designDescriptor =
      typeface == .serif
      ? baseDescriptor.withDesign(.serif) ?? baseDescriptor
      : baseDescriptor
    guard resolvedItalic else {
      return UIFont(descriptor: designDescriptor, size: height)
    }
    let italicDescriptor =
      designDescriptor.withSymbolicTraits(designDescriptor.symbolicTraits.union(.traitItalic))
      ?? designDescriptor
    return UIFont(descriptor: italicDescriptor, size: height)
  }

  private static func makeParagraphStyle(
    config: ParagraphRenderConfig,
    scaledSize: CGFloat,
    scale: CGFloat
  ) -> NSParagraphStyle {
    let style = NSMutableParagraphStyle()
    let clampedSpacing = max(0, min(config.lineSpacing, 2.0))
    style.lineSpacing = scaledSize * clampedSpacing * (scale > 1 ? 0.5 : 1.0)
    switch config.block {
    case .body:
      style.alignment = config.justified ? .justified : .natural
      style.hyphenationFactor = config.justified ? 0.7 : 0
      if config.indented && config.initial == nil {
        style.firstLineHeadIndent = scaledSize * 1.6
      }
    case .heading, .quote, .item, .code, .caption, .cell:
      style.alignment = .natural
    }
    return style
  }

  private static func color(for theme: ParagraphTheme, _ keyPath: KeyPath<Palette, UInt32>) -> UIColor {
    switch theme {
    case .paper: return hexColor(Palette.paper[keyPath: keyPath])
    case .sepia: return hexColor(Palette.sepia[keyPath: keyPath])
    case .snow: return hexColor(Palette.snow[keyPath: keyPath])
    case .dusk: return hexColor(Palette.dusk[keyPath: keyPath])
    case .night: return hexColor(Palette.night[keyPath: keyPath])
    case .ink: return hexColor(Palette.ink[keyPath: keyPath])
    case .auto:
      return UIColor { traits in
        let palette = traits.userInterfaceStyle == .dark ? Palette.night : Palette.paper
        return hexColor(palette[keyPath: keyPath])
      }
    }
  }

  private static func themedHex(
    theme: ParagraphTheme,
    light: UInt32,
    lightAlpha: CGFloat,
    dark: UInt32,
    darkAlpha: CGFloat
  ) -> UIColor {
    switch theme {
    case .paper, .sepia, .snow:
      return hexColor(light, alpha: lightAlpha)
    case .dusk, .night, .ink:
      return hexColor(dark, alpha: darkAlpha)
    case .auto:
      return UIColor { traits in
        let isDark = traits.userInterfaceStyle == .dark
        return hexColor(isDark ? dark : light, alpha: isDark ? darkAlpha : lightAlpha)
      }
    }
  }

  private static func hexColor(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
    UIColor(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: alpha
    )
  }
}

/// Recycles configured TextKit 1 `UITextView` instances so scrolling avoids repeated
/// text-interaction and layout-manager allocation spikes on the main thread.
@MainActor
public final class EffectParagraphTextPool {
  public static let shared = EffectParagraphTextPool()

  private var idle: [UITextView] = []
  private let maxCapacity = 28

  public var idleCount: Int { idle.count }

  public func dequeue() -> UITextView {
    if let view = idle.popLast() {
      return view
    }
    return Self.makeConfiguredTextView()
  }

  public func enqueue(_ view: UITextView) {
    if view.isFirstResponder {
      view.resignFirstResponder()
    }
    view.delegate = nil
    view.viewWithTag(LyridParagraphView.initialTag)?.removeFromSuperview()
    view.textContainer.exclusionPaths = []
    view.selectedRange = NSRange(location: 0, length: 0)
    view.attributedText = nil
    view.isSelectable = true
    view.accessibilityLabel = nil
    view.accessibilityHint = nil
    view.accessibilityCustomActions = nil
    view.accessibilityTraits = .staticText
    if idle.count < maxCapacity {
      idle.append(view)
    }
  }

  public func drain() {
    idle.removeAll()
    EffectParagraphLayoutCache.shared.clear()
  }

  private static func makeConfiguredTextView() -> UITextView {
    // TextKit 1 avoids TextKit 2's synchronous paragraph/fragment rebuild spikes on reassignment.
    let view = UITextView(usingTextLayoutManager: false)
    view.isEditable = false
    view.isScrollEnabled = false
    view.scrollsToTop = false
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.adjustsFontForContentSizeCategory = false
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return view
  }
}

/// Bounded width- and Dynamic-Type-keyed height cache for TextKit 1 paragraph measurements.
@MainActor
final class EffectParagraphLayoutCache {
  static let shared = EffectParagraphLayoutCache()

  struct Key: Hashable {
    let config: ParagraphRenderConfig
    let width: CGFloat
    let contentSizeCategory: UIContentSizeCategory
    let legibilityWeight: UILegibilityWeight
  }

  private var entries: [Key: CGFloat] = [:]
  private var order: [Key] = []
  private let maxEntries = 400

  func height(for key: Key) -> CGFloat? {
    entries[key]
  }

  func store(_ height: CGFloat, for key: Key) {
    if entries[key] == nil {
      if entries.count >= maxEntries, !order.isEmpty {
        entries.removeValue(forKey: order.removeFirst())
      }
      order.append(key)
    }
    entries[key] = height
  }

  func clear() {
    entries.removeAll()
    order.removeAll()
  }
}
