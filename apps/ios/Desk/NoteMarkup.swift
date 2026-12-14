import Foundation
import SwiftSoup

enum NoteMarkup {
  private static let code = /``(.+?)``|`([^`\n]+)`/
  private static let underlined = /<u>((?:\\[\\<]|(?!<\/u>).)+)<\/u>/.dotMatchesNewlines()
  private static let bare = /https?:\/\/|mailto:|tel:|\/|#|\?|\.\.?\//

  private enum Style { case words, marks, escaped, html }

  private struct Piece {
    var words: String
    var html: String
    var key: String { words.isEmpty ? html : words }
  }

  private struct Block {
    var lines: Range<Int>
    var html: String
  }

  private static let item = /(\s*)(?:[-•]|(\d{1,9})[.)])\s+/

  static func html(_ text: String, keeping original: String? = nil) -> String {
    let lines = split(text.drop(while: \.isWhitespace))
    let fresh = blocks(lines)
    let pieces = original.flatMap { read($0, .marks) } ?? []
    guard let original, pieces.contains(where: { !$0.words.isEmpty }) else { return joined(fresh) }
    let links = links(original)
    let places = places(pieces, in: lines, fresh)
    var result = ""
    var waiting = fresh[...]

    func rewrite() {
      let html = waiting.removeFirst().html
      result += links.reduce(html) { $0.replacing($1.key, with: $1.value) }
    }

    for (index, piece) in pieces.enumerated() {
      if let place = places[index] {
        while let next = waiting.first, next.lines.lowerBound < place.lowerBound { rewrite() }
        waiting = waiting.drop { $0.lines.lowerBound < place.upperBound }
        result += piece.html
      } else if piece.words.isEmpty {
        result += piece.html
      } else {
        let end = places[index...].lazy.compactMap { $0 }.first?.lowerBound ?? lines.count
        if let next = waiting.first, next.lines.lowerBound < end { rewrite() }
      }
    }
    while !waiting.isEmpty { rewrite() }
    return result
  }

  static func text(_ html: String) -> String {
    read(html, .marks).map(words) ?? html
  }

  static func plain(_ text: String) -> String { plain(html: html(text)) }

  static func plain(html: String) -> String {
    read(html, .words).map(words) ?? html
  }

  static func merged(_ mine: String, since base: String, with theirs: String) -> String {
    let before = read(base, .marks) ?? []
    let phone = changes(before, read(mine, .marks) ?? [])
    let site = changes(before, read(theirs, .marks) ?? [])

    func settled(_ old: [Piece], _ local: [Piece], _ remote: [Piece]) -> [Piece] {
      let words = local.map(\.key)
      if words == old.map(\.key) || words == remote.map(\.key) { return remote }
      return remote.map(\.key) == old.map(\.key) ? local : remote + local
    }

    var result = [Piece]()
    for index in 0...before.count {
      result += settled([], phone.added[index], site.added[index])
      guard index < before.count else { break }
      result += settled([before[index]], phone.kept[index], site.kept[index])
    }
    return result.map(\.html).joined()
  }

  private static func changes(_ old: [Piece], _ new: [Piece])
    -> (kept: [[Piece]], added: [[Piece]])
  {
    let matched = matches(old.map(\.key), new.map(\.key))
    var kept = old.map { _ in [Piece]() }
    var added = kept + [[]]
    var (from, start) = (0, 0)
    for index in 0...old.count {
      guard let place = index < old.count ? matched[index] : new.count else { continue }
      let shared = min(index - from, place - start)
      for step in 0..<shared { kept[from + step] = [new[start + step]] }
      added[index] = Array(new[(start + shared)..<place])
      if index < old.count { kept[index] = [new[place]] }
      (from, start) = (index + 1, place + 1)
    }
    return (kept, added)
  }

  private static func read(_ html: String, _ style: Style) -> [Piece]? {
    guard let page = try? SwiftSoup.parseBodyFragment(html), let body = page.body() else {
      return nil
    }
    page.outputSettings().prettyPrint(pretty: false)
    return withExtendedLifetime(page) { pieces(body, style) }
  }

  private static func words(_ pieces: [Piece]) -> String {
    pieces.map(\.words).filter { !$0.isEmpty }.joined(separator: "\n\n")
  }

  private static func links(_ html: String) -> [String: String] {
    var result = [String: String]()
    guard let page = try? SwiftSoup.parseBodyFragment(html) else { return result }
    for link in (try? page.select("a[href]").array()) ?? [] {
      guard let address = try? link.attr("href"), let details = try? link.getAttributes()?.html()
      else { continue }
      result["<a href=\"\(safe(address))\">"] = "<a\(details)>"
    }
    return result
  }

  private static func matches(_ old: [String], _ new: [String]) -> [Int: Int] {
    var (gone, added) = (Set<Int>(), Set<Int>())
    for change in new.difference(from: old) {
      switch change {
      case .remove(let index, _, _): gone.insert(index)
      case .insert(let index, _, _): added.insert(index)
      }
    }
    return Dictionary(
      uniqueKeysWithValues: zip(
        old.indices.filter { !gone.contains($0) }, new.indices.filter { !added.contains($0) }))
  }

  private static func places(_ pieces: [Piece], in lines: [Substring], _ fresh: [Block])
    -> [Range<Int>?]
  {
    let new = runs(lines)
    let old = pieces.map {
      let lines = split($0.words[...])
      return runs(lines).map { text(lines, $0) }
    }
    let matched = matches(old.flatMap { $0 }, new.map { text(lines, $0) })
    var start = 0
    return zip(pieces, old).map { piece, parts in
      defer { start += parts.count }
      let found = (start..<start + parts.count).compactMap { matched[$0] }
      guard found.count == parts.count, let first = found.first, let last = found.last,
        last - first == parts.count - 1
      else { return nil }
      let place = new[first].lowerBound..<new[last].upperBound
      let whole = fresh.allSatisfy {
        !$0.lines.overlaps(place)
          || $0.lines.lowerBound >= place.lowerBound && $0.lines.upperBound <= place.upperBound
      }
      return whole && text(lines, place) == ending(piece.words) ? place : nil
    }
  }

  private static func split(_ text: Substring) -> [Substring] {
    text.split(separator: "\n", omittingEmptySubsequences: false)
  }

  private static func runs(_ lines: [Substring]) -> [Range<Int>] {
    var result = [Range<Int>]()
    for index in lines.indices where !lines[index].allSatisfy(\.isWhitespace) {
      if let last = result.last, last.upperBound == index {
        result[result.count - 1] = last.lowerBound..<index + 1
      } else {
        result.append(index..<index + 1)
      }
    }
    return result
  }

  private static func text(_ lines: [Substring], _ place: Range<Int>) -> String {
    ending(lines[place].joined(separator: "\n"))
  }

  private static func ending(_ text: String) -> String {
    var text = text[...]
    while text.last?.isWhitespace == true { text.removeLast() }
    return String(text)
  }

  private static func joined(_ blocks: [Block]) -> String { blocks.map(\.html).joined() }

  private static func blocks(_ lines: [Substring]) -> [Block] {
    var result = [Block]()
    var paragraph = [Substring]()
    var index = 0

    func add(from start: Int, _ html: String) {
      result.append(Block(lines: start..<index, html: html))
    }
    func close() {
      guard !paragraph.isEmpty else { return }
      let words = inline(paragraph.map(unguarded).joined(separator: "\n"))
      add(from: index - paragraph.count, "<p>\(words)</p>")
      paragraph = []
    }

    while index < lines.count {
      let start = index
      let line = lines[index]
      if let fence = line.wholeMatch(of: /\s*(`{3,})([^\s`]*)\s*/),
        let end = lines[(index + 1)...].firstIndex(where: {
          $0.trimmingCharacters(in: .whitespaces) == fence.1
        })
      {
        close()
        let kind = fence.2.isEmpty ? "" : " class=\"language-\(safe(String(fence.2)))\""
        let words = safe(lines[(index + 1)..<end].joined(separator: "\n"))
        index = end + 1
        add(from: start, "<pre><code\(kind)>\(words)</code></pre>")
      } else if line.allSatisfy(\.isWhitespace) {
        close()
        index += 1
      } else if line.wholeMatch(of: /\s*-{3,}\s*/) != nil {
        close()
        index += 1
        add(from: start, "<hr>")
      } else if line.prefixMatch(of: item) != nil {
        close()
        let html = list(lines, from: &index)
        add(from: start, html)
      } else if let mark = line.prefixMatch(of: /#{1,6}\s+/) {
        close()
        index += 1
        add(from: start, "<h3>\(inline(String(line[mark.range.upperBound...])))</h3>")
      } else if line.hasPrefix(">") {
        close()
        var quoted = [Substring]()
        while index < lines.count, let mark = lines[index].prefixMatch(of: />\s?/) {
          quoted.append(lines[index][mark.range.upperBound...])
          index += 1
        }
        add(from: start, "<blockquote>\(joined(blocks(quoted)))</blockquote>")
      } else {
        paragraph.append(line)
        index += 1
      }
    }
    close()
    return result
  }

  private static func list(_ lines: [Substring], from index: inout Int) -> String {
    guard let first = lines[index].prefixMatch(of: item) else { return "" }
    let deeper = first.1.count + 2
    let ordered = first.2 != nil
    var width = 0
    var items = [[Substring]]()
    while index < lines.count {
      let line = lines[index]
      if let mark = line.prefixMatch(of: item), mark.1.count < deeper {
        guard (mark.2 != nil) == ordered else { break }
        width = mark.0.count
        items.append([line[mark.range.upperBound...]])
      } else if line.allSatisfy(\.isWhitespace) {
        guard let next = lines[index...].first(where: { !$0.allSatisfy(\.isWhitespace) }),
          indent(next) >= deeper
        else { break }
        items[items.count - 1].append("")
      } else if indent(line) >= deeper {
        items[items.count - 1].append(line.dropFirst(min(indent(line), width)))
      } else {
        break
      }
      index += 1
    }
    let number = first.2.flatMap { Int($0) } ?? 1
    let open = ordered ? (number == 1 ? "<ol>" : "<ol start=\"\(number)\">") : "<ul>"
    return open + items.map { "<li>\(joined(blocks($0)))</li>" }.joined()
      + (ordered ? "</ol>" : "</ul>")
  }

  private static func indent(_ line: Substring) -> Int {
    line.prefix { $0.isWhitespace }.count
  }

  private static func safe(_ text: String) -> String {
    text.replacing("&", with: "&amp;").replacing("<", with: "&lt;")
      .replacing(">", with: "&gt;").replacing("\"", with: "&quot;")
  }

  private static func opens(_ line: String) -> Bool {
    line.hasPrefix(">") || line.prefixMatch(of: item) != nil
      || line.prefixMatch(of: /#{1,6}\s+/) != nil || line.wholeMatch(of: /\s*-{3,}\s*/) != nil
  }

  private static func guarded(_ line: Substring) -> String {
    guard let mark = line.prefixMatch(of: /(\s*(?:\d{1,9})?)\\*(?=[#>•.)-])/),
      opens(String(mark.1 + line[mark.range.upperBound...]))
    else { return String(line) }
    return "\(mark.1)\\\(line[mark.1.endIndex...])"
  }

  private static func unguarded(_ line: Substring) -> String {
    guard let mark = line.prefixMatch(of: /(\s*(?:\d{1,9})?)\\+(?=[#>•.)-])/),
      opens(String(mark.1 + line[mark.range.upperBound...]))
    else { return String(line) }
    return String(mark.1 + line[mark.1.endIndex...].dropFirst())
  }

  private static func special(_ text: Substring, linked: Bool) -> Bool {
    switch text.first {
    case "*", "`", "~": true
    case "<": text.prefixMatch(of: /<\/?u>/) != nil
    case "[": linked
    case "]": linked || text.dropFirst().first == "("
    default: false
    }
  }

  private static func escaped(_ text: String, linked: Bool) -> String {
    text.replacing(/(\\*)([*`~\[\]<])/) { match in
      guard special(text[match.2.startIndex...], linked: linked) else { return String(match.0) }
      return "\(match.1)\(match.1)\\\(match.2)"
    }
  }

  private static func escape(_ text: Substring, linked: Bool) -> Character? {
    guard text.first == "\\", special(text.drop { $0 == "\\" }, linked: linked) else { return nil }
    return text.dropFirst().first
  }

  private static func closed(_ text: String, before next: String, linked: Bool) -> String {
    guard special(next[...], linked: linked) else { return text }
    return text + String(repeating: "\\", count: text.reversed().prefix { $0 == "\\" }.count)
  }

  private static func address(_ text: String) -> String? {
    let scheme = text.prefixMatch(of: /\s*([A-Za-z][A-Za-z0-9+.\-]*):/)?.1.lowercased()
    guard !text.trimmed.isEmpty, !["javascript", "data", "vbscript"].contains(scheme) else {
      return nil
    }
    return text
  }

  private static func destination(_ text: String) -> String {
    var depth = 0
    let balanced = text.allSatisfy {
      if $0 == "(" { depth += 1 }
      if $0 == ")" { depth -= 1 }
      return depth >= 0 && !$0.isWhitespace && $0 != "<" && $0 != ">"
    }
    if balanced, depth == 0, text.prefixMatch(of: bare) != nil { return text }
    return "<"
      + text.replacing("<", with: "%3C").replacing(">", with: "%3E")
      .replacing("\n", with: "%0A") + ">"
  }

  private static func link(_ text: Substring) -> (words: String, address: String, size: Int)? {
    var rest = text.dropFirst()
    var depth = 1
    while let next = rest.first {
      if escape(rest, linked: true) != nil {
        rest = rest.dropFirst(2)
        continue
      }
      if next == "`", let code = rest.prefixMatch(of: code) {
        rest = rest[code.range.upperBound...]
        continue
      }
      if next == "[" { depth += 1 }
      if next == "]" { depth -= 1 }
      if depth == 0 { break }
      rest = rest.dropFirst()
    }
    let words = text[text.index(after: text.startIndex)..<rest.startIndex]
    rest = rest.dropFirst()
    guard depth == 0, !words.isEmpty, rest.first == "(" else { return nil }
    let place = rest.dropFirst()
    var target: Substring
    var end: String.Index
    if let angled = place.prefixMatch(of: /<([^<>\n]+)>\)/) {
      (target, end) = (angled.1, angled.range.upperBound)
    } else {
      var open = 1
      target = place.prefix {
        if $0 == "(" { open += 1 }
        if $0 == ")" { open -= 1 }
        return open > 0 && !$0.isWhitespace
      }
      guard open == 0, target.prefixMatch(of: bare) != nil else { return nil }
      end = place.index(after: target.endIndex)
    }
    guard let address = address(String(target)) else { return nil }
    return (String(words), address, text.distance(from: text.startIndex, to: end))
  }

  private struct Run {
    let mark: Character
    let size: Int
    let opens: Bool
    let closes: Bool
    var left: Int
    var passed = false
    var ends = ""
    var starts = ""

    func pairs(with other: Run) -> Bool {
      guard mark == other.mark, opens, !passed, left > 0, mark == "*" || left > 1 else {
        return false
      }
      let both = opens && closes || other.opens && other.closes
      return mark != "*" || !both || (size + other.size) % 3 != 0
        || size % 3 == 0 && other.size % 3 == 0
    }
  }

  private static func inline(_ text: String, linked: Bool = false) -> String {
    var parts = [String]()
    var runs = [Int: Run]()
    var rest = text[...]
    var before: Character?

    while let next = rest.first {
      var size = 1
      let plain = rest.prefix { !"\\`[<*~\n".contains($0) }
      if !plain.isEmpty {
        parts.append(safe(String(plain)))
        size = plain.count
      } else if let literal = escape(rest, linked: linked) {
        parts.append(safe(String(literal)))
        size = 2
      } else if next == "`", let found = rest.prefixMatch(of: code) {
        parts.append("<code>\(safe(String(found.1 ?? found.2 ?? "")))</code>")
        size = found.0.count
      } else if next == "[", let link = link(rest) {
        parts.append("<a href=\"\(safe(link.address))\">\(inline(link.words, linked: true))</a>")
        size = link.size
      } else if next == "<", let line = rest.prefixMatch(of: underlined) {
        parts.append("<u>\(inline(String(line.1), linked: linked))</u>")
        size = line.0.count
      } else if next == "*" || next == "~" {
        size = rest.prefix { $0 == next }.count
        let after = rest.dropFirst(size).first
        runs[parts.count] = Run(
          mark: next, size: size, opens: after?.isWhitespace == false,
          closes: before?.isWhitespace == false, left: size)
        parts.append("")
      } else {
        parts.append(next == "\n" ? "<br>" : safe(String(next)))
      }
      before = rest.dropFirst(size - 1).first
      rest = rest.dropFirst(size)
    }
    pair(&runs)
    for (index, run) in runs {
      parts[index] =
        run.ends + String(repeating: run.mark, count: run.left) + run.starts
    }
    return parts.joined()
  }

  private static func pair(_ runs: inout [Int: Run]) {
    let order = runs.keys.sorted()
    for (place, index) in order.enumerated() {
      var first = place - 1
      while first >= 0, let close = runs[index], close.closes, close.left > 0,
        close.mark == "*" || close.left > 1
      {
        guard let open = runs[order[first]], open.pairs(with: close) else {
          first -= 1
          continue
        }
        let size =
          open.mark == "~" ? 2 : min(open.left, close.left) == 2 ? 2 : 1
        let name = open.mark == "~" ? "s" : size == 2 ? "strong" : "em"
        runs[order[first]]?.left -= size
        runs[order[first]]?.starts = "<\(name)>" + open.starts
        runs[index]?.left -= size
        runs[index]?.ends += "</\(name)>"
        for between in order[(first + 1)..<place] { runs[between]?.passed = true }
      }
    }
  }

  private static func pieces(_ element: Element, _ style: Style) -> [Piece] {
    var result = [Piece]()
    var loose = [Node]()
    var html = ""

    func close() {
      if !loose.isEmpty { result.append(Piece(words: leaf(loose, style), html: html)) }
      (loose, html) = ([], "")
    }

    for node in element.getChildNodes() {
      let source = ((try? node.outerHtml()) ?? "").replacing(/<(br|hr) \/>/) { "<\($0.1)>" }
      if let child = node as? Element, let words = block(child, style) {
        close()
        result.append(Piece(words: words, html: source))
      } else {
        loose.append(node)
        html += source
      }
    }
    close()
    return result
  }

  private static func block(_ element: Element, _ style: Style) -> String? {
    let marks = style == .marks
    switch element.tagName() {
    case "p": return leaf(element.getChildNodes(), style)
    case "div", "section", "article": return joined(element, style)
    case "h1", "h2", "h3", "h4", "h5", "h6":
      return leaf(element.getChildNodes(), style, heading: true)
    case "hr": return marks ? "---" : ""
    case "pre":
      let words = spans(element.getChildNodes(), .words)
      guard marks else { return words }
      let name = (try? element.select("code").first()?.className()) ?? ""
      let kind = name.hasPrefix("language-") ? String(name.dropFirst(9)) : ""
      let longest = words.matches(of: /`+/).map(\.0.count).max() ?? 0
      let fence = String(repeating: "`", count: max(3, longest + 1))
      return "\(fence)\(kind)\n\(words)\n\(fence)"
    case "blockquote":
      let words = joined(element, style)
      guard marks else { return words }
      return words.components(separatedBy: "\n").map { $0.isEmpty ? ">" : "> " + $0 }
        .joined(separator: "\n")
    case "ul", "ol":
      let start = Int((try? element.attr("start")) ?? "") ?? 1
      let items = element.children().array().filter { $0.tagName() == "li" }
      return items.enumerated().map { index, item in
        let mark = element.tagName() == "ol" ? "\(start + index). " : "- "
        let lines = joined(item, style).components(separatedBy: "\n")
        let gap = String(repeating: " ", count: mark.count)
        return mark
          + lines.enumerated().map { $0 == 0 || $1.isEmpty ? $1 : gap + $1 }
          .joined(separator: "\n")
      }.joined(separator: "\n")
    default: return nil
    }
  }

  private static func joined(_ element: Element, _ style: Style) -> String {
    pieces(element, style).filter { !$0.words.isEmpty }.reduce("") { result, piece in
      if result.isEmpty { return piece.words }
      let nested = element.tagName() == "li" && piece.words.prefixMatch(of: item) != nil
      return result + (nested ? "\n" : "\n\n") + piece.words
    }
  }

  private static func leaf(_ nodes: [Node], _ style: Style, heading: Bool = false) -> String {
    let words = spans(nodes, style).trimmed
    guard style == .marks, !words.isEmpty else { return words }
    let lead = heading ? "### " : ""
    let tag = heading ? "h3" : "p"
    let wanted = spans(nodes, .html).trimmed.split(separator: /\n(?:[^\S\n]*\n)+/)
      .map { "<\(tag)>\($0.replacing("\n", with: "<br>"))</\(tag)>" }.joined()
    if joined(blocks(split((lead + words)[...]))) == wanted { return lead + words }
    let careful = spans(nodes, .escaped).trimmed
    return heading
      ? lead + careful : split(careful[...]).map(guarded).joined(separator: "\n")
  }

  private static func spans(_ nodes: [Node], _ style: Style, linked: Bool = false) -> String {
    let parts = nodes.map { span($0, style, linked: linked) }
    guard style == .escaped else { return parts.joined() }
    return parts.reversed().reduce("") { closed($1, before: $0, linked: linked) + $0 }
  }

  private static func span(_ node: Node, _ style: Style, linked: Bool) -> String {
    if let text = node as? TextNode {
      let words = text.getWholeText()
      switch style {
      case .words, .marks: return words
      case .escaped: return escaped(words, linked: linked)
      case .html: return safe(words)
      }
    }
    guard let element = node as? Element else { return "" }
    if element.tagName() == "br" { return "\n" }
    let nodes = element.getChildNodes()
    if style == .words { return spans(nodes, style) }
    let html = style == .html

    func wrapped(_ words: String, _ open: String, _ close: String) -> String {
      words.split(separator: /\n{2,}/, omittingEmptySubsequences: false).map { part in
        let core = String(part).trimmed
        guard !core.isEmpty else { return String(part) }
        let lead = part.prefix { $0.isWhitespace }
        let trail = part.dropFirst(lead.count + core.count)
        let inside =
          style == .escaped && !open.hasPrefix("`")
          ? closed(core, before: close, linked: linked || open == "[") : core
        return "\(lead)\(open)\(inside)\(close)\(trail)"
      }.joined(separator: "\n\n")
    }

    let words = spans(nodes, style, linked: linked)
    switch element.tagName() {
    case "strong", "b": return wrapped(words, html ? "<strong>" : "**", html ? "</strong>" : "**")
    case "em", "i": return wrapped(words, html ? "<em>" : "*", html ? "</em>" : "*")
    case "s", "del", "strike": return wrapped(words, html ? "<s>" : "~~", html ? "</s>" : "~~")
    case "u": return wrapped(words, "<u>", "</u>")
    case "code":
      let words = spans(nodes, .words)
      if html { return wrapped(safe(words), "<code>", "</code>") }
      let mark = words.contains("`") ? "``" : "`"
      return wrapped(words, mark, mark)
    case "a":
      guard let address = address((try? element.attr("href")) ?? "") else { return words }
      let inside = spans(nodes, style, linked: true)
      return html
        ? wrapped(inside, "<a href=\"\(safe(address))\">", "</a>")
        : wrapped(inside, "[", "](\(destination(address)))")
    default: return words
    }
  }
}
