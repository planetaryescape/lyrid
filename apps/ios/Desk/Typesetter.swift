import UIKit

struct Typesetter {
  static let initialTag = 77
  let line: String
  let look: LineLook
  let choice: TypeChoice
  let size: CGFloat
  var marks = [PassageInk]()
  var remarks = [Annotation]()
  var wash: UIColor?
  var initial: Character?

  func written() -> NSAttributedString {
    let start = CACurrentMediaTime()
    let signpost = ReaderDiagnostics.signposter.beginInterval("typeset")
    defer {
      ReaderDiagnostics.signposter.endInterval("typeset", signpost)
      ReaderDiagnostics.shared.recordTypeset(durationMs: (CACurrentMediaTime() - start) * 1000.0)
    }
    let whole = NSRange(location: 0, length: line.utf16.count)
    let body = NSMutableAttributedString(
      string: line,
      attributes: [.font: font(.plain), .foregroundColor: color, .paragraphStyle: paragraph])
    for span in look.spans where NSMaxRange(span.range) <= whole.length {
      body.addAttributes(attributes(span.style), range: span.range)
    }
    if let wash { body.addAttribute(.backgroundColor, value: wash, range: whole) }
    for remark in remarks {
      guard let range = remark.range(in: line) else { continue }
      body.addAttributes(
        [
          .underlineStyle: NSUnderlineStyle.thick.rawValue,
          .underlineColor: remark.tint.withAlphaComponent(0.55),
        ], range: range)
    }
    for ink in marks {
      guard let range = ink.range(in: line) else { continue }
      let tint = PassageInk.tint(ink.color)
      if ink.kind == "highlight" {
        body.addAttribute(.backgroundColor, value: tint, range: range)
      } else {
        body.addAttributes(
          [.underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: tint], range: range)
      }
    }
    if let initial {
      body.addAttributes(
        [.font: UIFont.systemFont(ofSize: 0.1), .foregroundColor: UIColor.clear],
        range: NSRange(location: 0, length: String(initial).utf16.count))
    }
    return body
  }

  private var scale: CGFloat {
    switch look.block {
    case .heading(let level): [1.5, 1.35, 1.2, 1.1, 1, 1][min(max(level, 1), 6) - 1]
    case .caption: 0.8
    case .code, .cell: 0.86
    default: 1
    }
  }

  private var color: UIColor {
    switch look.block {
    case .caption: UIColor(DeskColor.muted)
    case .quote: UIColor(DeskColor.soft)
    default: UIColor(DeskColor.ink)
    }
  }

  private func font(_ style: LineLook.Style) -> UIFont {
    let height = size * scale * (style.raised || style.lowered ? 0.7 : 1)
    if style.code || look.block == .code {
      return .monospacedSystemFont(ofSize: height * 0.94, weight: style.bold ? .semibold : .regular)
    }
    var bold = style.bold
    var italic = style.italic
    switch look.block {
    case .heading: bold = true
    case .cell(_, _, let header): bold = bold || header
    case .quote: italic.toggle()
    default: break
    }
    return choice.face.font(height, bold: bold, italic: italic)
  }

  private var paragraph: NSParagraphStyle {
    let style = NSMutableParagraphStyle()
    style.lineSpacing = size * choice.spacing * (scale > 1 ? 0.5 : 1)
    switch look.block {
    case .body:
      style.alignment = choice.justified ? .justified : .natural
      style.hyphenationFactor = choice.justified ? 0.7 : 0
      if choice.indented && initial == nil { style.firstLineHeadIndent = size * 1.6 }
    default: style.alignment = .natural
    }
    return style
  }

  private func attributes(_ style: LineLook.Style) -> [NSAttributedString.Key: Any] {
    var found: [NSAttributedString.Key: Any] = [.font: font(style)]
    if style.code && look.block != .code { found[.backgroundColor] = UIColor(DeskColor.chip) }
    if style.struck { found[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
    if style.raised { found[.baselineOffset] = size * scale * 0.32 }
    if style.lowered { found[.baselineOffset] = -size * scale * 0.14 }
    if let link = style.link.flatMap(URL.init) {
      found[.link] = link
      found[.underlineStyle] = NSUnderlineStyle.single.rawValue
    }
    return found
  }
}
