import Foundation
import SwiftSoup

struct RichText: Equatable {
  var lines = [String]()
  var looks = [Int: LineLook]()
}

struct LineLook: Codable, Equatable, Hashable {
  enum Block: Codable, Equatable, Hashable {
    case body
    case heading(Int)
    case quote
    case item(marker: String, depth: Int)
    case code
    case caption
    case cell(row: Int, column: Int, header: Bool)
  }

  struct Span: Codable, Equatable, Hashable {
    var start: Int
    var length: Int
    var style: Style
    var range: NSRange { NSRange(location: start, length: length) }
  }

  struct Style: Codable, Hashable {
    var bold = false
    var italic = false
    var code = false
    var struck = false
    var raised = false
    var lowered = false
    var link: String?
    static let plain = Style()
  }

  struct Picture: Codable, Equatable, Hashable, Identifiable {
    var url: URL
    var words: String
    var id: URL { url }
  }

  var block = Block.body
  var spans = [Span]()
  var before = [Picture]()
  var after = [Picture]()

  var plain: Bool { self == LineLook() }

  static func rows(_ looks: [Int: LineLook]?, count: Int) -> [[Int]] {
    guard let looks, !looks.isEmpty else { return (0..<count).map { [$0] } }
    var rows = [[Int]]()
    var current: Int?
    for index in 0..<count {
      if case .cell(let row, _, _) = looks[index]?.block {
        if row == current { rows[rows.count - 1].append(index) } else { rows.append([index]) }
        current = row
      } else {
        rows.append([index])
        current = nil
      }
    }
    return rows
  }
}

final class BlockReader: NodeVisitor {
  private static let inline: Set = ["ins", "del", "s", "math"]
  private struct List {
    var ordered: Bool
    var next: Int
  }
  private var text = RichText()
  private var buffer = [(Character, LineLook.Style)]()
  private var pre = 0
  private var styles = [LineLook.Style.plain]
  private var heading: Int?
  private var quotes = 0
  private var lists = [List]()
  private var marker: String?
  private var caption = 0
  private var row = 0
  private var column = 0
  private var cell: LineLook.Block?
  private var pictures = [LineLook.Picture]()

  func head(_ node: Node, _ level: Int) {
    if let words = node as? TextNode {
      let style = styles.last ?? .plain
      for letter in words.getWholeText() {
        buffer.append((pre > 0 || !letter.isWhitespace ? letter : " ", style))
      }
    } else if let element = node as? Element {
      if element.tagName() == "br" { buffer.append(("\n", .plain)) }
      boundary(element)
      open(element)
    }
  }

  func tail(_ node: Node, _ level: Int) {
    guard let element = node as? Element else { return }
    boundary(element)
    close(element)
  }

  func finish() -> RichText {
    flush()
    if !pictures.isEmpty, let last = text.lines.indices.last {
      text.looks[last, default: LineLook()].after = pictures
    }
    return text
  }

  private func open(_ element: Element) {
    let name = element.tagName()
    var style = styles.last ?? .plain
    switch name {
    case "pre": pre += 1
    case "b", "strong": style.bold = true
    case "i", "em", "cite": style.italic = true
    case "code", "kbd", "samp": if pre == 0 { style.code = true }
    case "s", "del": style.struck = true
    case "sup": style.raised = true
    case "sub": style.lowered = true
    case "a": style.link = link(element)
    case "h1", "h2", "h3", "h4", "h5", "h6": heading = Int(name.suffix(1))
    case "blockquote": quotes += 1
    case "ul": lists.append(List(ordered: false, next: 1))
    case "ol":
      lists.append(List(ordered: true, next: Int((try? element.attr("start")) ?? "") ?? 1))
    case "li":
      if let list = lists.indices.last {
        marker = lists[list].ordered ? "\(lists[list].next)." : "•"
        lists[list].next += 1
      }
    case "figcaption": caption += 1
    case "tr":
      row += 1
      column = 0
    case "td", "th":
      cell = .cell(row: row, column: column, header: name == "th")
      column += 1
    case "img": picture(element)
    default: break
    }
    styles.append(style)
  }

  private func close(_ element: Element) {
    if styles.count > 1 { styles.removeLast() }
    switch element.tagName() {
    case "pre": pre -= 1
    case "h1", "h2", "h3", "h4", "h5", "h6": heading = nil
    case "blockquote": quotes -= 1
    case "ul", "ol": _ = lists.popLast()
    case "li": marker = nil
    case "figcaption": caption -= 1
    case "td", "th": cell = nil
    default: break
    }
  }

  private func link(_ element: Element) -> String? {
    let written = (try? element.attr("href")) ?? ""
    if written.hasPrefix("#") { return nil }
    let address = (try? element.absUrl("href")).flatMap { $0.isEmpty ? nil : $0 } ?? written
    guard let scheme = URL(string: address)?.scheme?.lowercased(),
      ["http", "https", "mailto"].contains(scheme)
    else { return nil }
    return address
  }

  private func picture(_ element: Element) {
    let names = ["src", "data-src", "data-original"]
    let found = names.compactMap { name -> URL? in
      let address =
        (try? element.absUrl(name)).flatMap { $0.isEmpty ? nil : $0 }
        ?? (try? element.attr(name)) ?? ""
      guard let url = URL(string: address), ["http", "https"].contains(url.scheme?.lowercased())
      else { return nil }
      return url.secured
    }.first
    let tiny = ["width", "height"].contains {
      ((try? element.attr($0)).flatMap(Double.init) ?? 100) < 24
    }
    guard let found, !tiny, !pictures.contains(where: { $0.url == found }) else { return }
    pictures.append(
      LineLook.Picture(url: found, words: (try? element.attr("alt")) ?? ""))
  }

  private var block: LineLook.Block {
    if pre > 0 { return .code }
    if let heading { return .heading(heading) }
    if let cell { return cell }
    if caption > 0 { return .caption }
    if !lists.isEmpty { return .item(marker: marker ?? "", depth: lists.count - 1) }
    return quotes > 0 ? .quote : .body
  }

  private func boundary(_ element: Element) {
    guard element.isBlock(), !Self.inline.contains(element.tagName()) else { return }
    if pre > 0 && element.tagName() != "pre" {
      if let last = buffer.last, last.0 != "\n" { buffer.append(("\n", .plain)) }
    } else {
      flush()
    }
  }

  private func flush() {
    defer { buffer = [] }
    if pre > 0 {
      let whole = buffer.drop { $0.0.isNewline }
      let code = whole.prefix((whole.lastIndex { !$0.0.isNewline } ?? -1) - whole.startIndex + 1)
      if code.contains(where: { !$0.0.isWhitespace }) { add(Array(code)) }
      return
    }
    var part = [(Character, LineLook.Style)]()
    for line in buffer.split(omittingEmptySubsequences: false, whereSeparator: { $0.0 == "\n" }) {
      let words = squeezed(line)
      if words.isEmpty {
        if !part.isEmpty { add(part) }
        part = []
      } else {
        if !part.isEmpty { part.append(("\n", .plain)) }
        part += words
      }
    }
    if !part.isEmpty { add(part) }
  }

  private func squeezed(_ line: ArraySlice<(Character, LineLook.Style)>) -> [(
    Character, LineLook.Style
  )] {
    var result = [(Character, LineLook.Style)]()
    var gap: LineLook.Style?
    for (letter, style) in line {
      if letter.isWhitespace {
        if gap == nil { gap = style }
      } else {
        if let gap, !result.isEmpty { result.append((" ", gap)) }
        gap = nil
        result.append((letter, style))
      }
    }
    return result
  }

  private func add(_ letters: [(Character, LineLook.Style)]) {
    var look = LineLook(block: block, before: pictures)
    pictures = []
    marker = marker == nil ? nil : ""
    var offset = 0
    for (letter, style) in letters {
      let length = String(letter).utf16.count
      defer { offset += length }
      guard style != .plain else { continue }
      if let last = look.spans.indices.last, look.spans[last].style == style,
        look.spans[last].start + look.spans[last].length == offset
      {
        look.spans[last].length += length
      } else {
        look.spans.append(LineLook.Span(start: offset, length: length, style: style))
      }
    }
    if !look.plain { text.looks[text.lines.count] = look }
    text.lines.append(String(letters.map(\.0)))
  }
}
