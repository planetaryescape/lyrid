import Foundation
import SwiftSoup

enum NoteMarkup {
  private typealias Piece = (words: String, html: String)

  private static let bold = /\*\*(\S(?:.*?\S)??)\*\*(?!\*)/.dotMatchesNewlines()
  private static let italic = /\*([^\s*](?:[^*]*?[^\s*])??)\*/
  private static let struck = /~~(\S(?:.*?\S)??)~~/.dotMatchesNewlines()
  private static let underlined = /&lt;u&gt;(.+?)&lt;\/u&gt;/.dotMatchesNewlines()
  private static let code = /`([^`\n]+)`/
  private static let link = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/
  private static let item = /(\s*)(?:[-•]|(\d{1,9})[.)])\s+/

  static func html(_ text: String, keeping original: String? = nil) -> String {
    var rest = text.trimmed[...]
    var pieces = original.flatMap { read($0, marks: true) } ?? []
    var head = ""
    var tail = ""
    while let first = pieces.first, rest == first.words || rest.hasPrefix(first.words + "\n\n") {
      head += first.html
      rest = rest.dropFirst(first.words.count).drop { $0 == "\n" }
      pieces.removeFirst()
    }
    while let last = pieces.last, rest == last.words || rest.hasSuffix("\n\n" + last.words) {
      tail = last.html + tail
      rest = rest.dropLast(last.words.count)
      while rest.last == "\n" { rest.removeLast() }
      pieces.removeLast()
    }
    return head + blocks(rest.split(separator: "\n", omittingEmptySubsequences: false)) + tail
  }

  static func text(_ html: String) -> String {
    read(html, marks: true)?.map(\.words).joined(separator: "\n\n") ?? html
  }

  static func plain(_ text: String) -> String {
    read(html(text), marks: false)?.map(\.words).joined(separator: "\n\n") ?? text
  }

  private static func read(_ html: String, marks: Bool) -> [Piece]? {
    guard let page = try? SwiftSoup.parseBodyFragment(html), let body = page.body() else {
      return nil
    }
    page.outputSettings().prettyPrint(pretty: false)
    return withExtendedLifetime(page) { pieces(body, marks: marks) }
  }

  private static func blocks(_ lines: [Substring]) -> String {
    var result = ""
    var paragraph = [Substring]()
    var index = 0

    func close() {
      if !paragraph.isEmpty { result += "<p>\(inline(paragraph.joined(separator: "\n")))</p>" }
      paragraph = []
    }

    while index < lines.count {
      let line = lines[index]
      if let fence = line.wholeMatch(of: /\s*```(\S*)\s*/),
        let end = lines[(index + 1)...].firstIndex(where: {
          $0.trimmingCharacters(in: .whitespaces) == "```"
        })
      {
        close()
        let kind = fence.1.isEmpty ? "" : " class=\"language-\(safe(String(fence.1)))\""
        let words = safe(lines[(index + 1)..<end].joined(separator: "\n"))
        result += "<pre><code\(kind)>\(words)</code></pre>"
        index = end + 1
      } else if line.allSatisfy(\.isWhitespace) {
        close()
        index += 1
      } else if line.wholeMatch(of: /\s*-{3,}\s*/) != nil {
        close()
        result += "<hr>"
        index += 1
      } else if line.prefixMatch(of: item) != nil {
        close()
        result += list(lines, from: &index)
      } else if let mark = line.prefixMatch(of: /#{1,6}\s+/) {
        close()
        result += "<h3>\(inline(String(line[mark.range.upperBound...])))</h3>"
        index += 1
      } else if line.hasPrefix(">") {
        close()
        var quoted = [Substring]()
        while index < lines.count, let mark = lines[index].prefixMatch(of: />\s?/) {
          quoted.append(lines[index][mark.range.upperBound...])
          index += 1
        }
        result += "<blockquote>\(blocks(quoted))</blockquote>"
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
    return open + items.map { "<li>\(blocks($0))</li>" }.joined() + (ordered ? "</ol>" : "</ul>")
  }

  private static func indent(_ line: Substring) -> Int {
    line.prefix { $0.isWhitespace }.count
  }

  private static func safe(_ text: String) -> String {
    text.replacing("&", with: "&amp;").replacing("<", with: "&lt;")
      .replacing(">", with: "&gt;").replacing("\"", with: "&quot;")
  }

  private static func inline(_ text: String) -> String {
    var held = [String]()
    func hold(_ words: String) -> String {
      held.append(words)
      return "\u{E000}\(held.count - 1)\u{E001}"
    }
    return safe(text)
      .replacing(code) { hold("<code>\($0.1)</code>") }
      .replacing(link) { "<a href=\"\(hold(String($0.2)))\">\($0.1)</a>" }
      .replacing(underlined) { "<u>\($0.1)</u>" }
      .replacing(bold) { "<strong>\($0.1)</strong>" }
      .replacing(italic) { "<em>\($0.1)</em>" }
      .replacing(struck) { "<s>\($0.1)</s>" }
      .replacing("\n", with: "<br>")
      .replacing(/\x{E000}(\d+)\x{E001}/) { match in
        Int(match.1).flatMap { held.indices.contains($0) ? held[$0] : nil } ?? ""
      }
  }

  private static func pieces(_ element: Element, marks: Bool) -> [Piece] {
    var result = [Piece]()
    var loose: Piece = ("", "")
    var blank = ""

    func add(_ words: String, _ html: String) {
      if words.isEmpty {
        blank += html
      } else {
        result.append((words, blank + html))
        blank = ""
      }
    }
    func close() {
      if !loose.html.isEmpty { add(loose.words.trimmed, "<p>\(loose.html)</p>") }
      loose = ("", "")
    }

    for node in element.getChildNodes() {
      let html = ((try? node.outerHtml()) ?? "").replacing(/<(br|hr) \/>/) { "<\($0.1)>" }
      if let child = node as? Element, let words = block(child, marks: marks) {
        close()
        add(words, html)
      } else {
        loose.words += span(node, marks: marks)
        loose.html += html
      }
    }
    close()
    if !blank.isEmpty, let last = result.indices.last { result[last].html += blank }
    return result
  }

  private static func block(_ element: Element, marks: Bool) -> String? {
    switch element.tagName() {
    case "p": return spans(element, marks: marks).trimmed
    case "div", "section", "article": return joined(element, marks: marks)
    case "h1", "h2", "h3", "h4", "h5", "h6":
      return (marks ? "### " : "") + spans(element, marks: marks).trimmed
    case "hr": return marks ? "---" : ""
    case "pre":
      let words = spans(element, marks: false)
      let name = (try? element.select("code").first()?.className()) ?? ""
      let kind = name.hasPrefix("language-") ? String(name.dropFirst(9)) : ""
      return marks ? "```\(kind)\n\(words)\n```" : words
    case "blockquote":
      let words = joined(element, marks: marks)
      guard marks else { return words }
      return words.components(separatedBy: "\n").map { $0.isEmpty ? ">" : "> " + $0 }
        .joined(separator: "\n")
    case "ul", "ol":
      let start = Int((try? element.attr("start")) ?? "") ?? 1
      let items = element.children().array().filter { $0.tagName() == "li" }
      return items.enumerated().map { index, item in
        let mark = element.tagName() == "ol" ? "\(start + index). " : "- "
        let lines = joined(item, marks: marks).components(separatedBy: "\n")
        let gap = String(repeating: " ", count: mark.count)
        return mark
          + lines.enumerated().map { $0 == 0 || $1.isEmpty ? $1 : gap + $1 }
          .joined(separator: "\n")
      }.joined(separator: "\n")
    default: return nil
    }
  }

  private static func joined(_ element: Element, marks: Bool) -> String {
    pieces(element, marks: marks).reduce("") { result, piece in
      if result.isEmpty { return piece.words }
      let nested = element.tagName() == "li" && piece.words.prefixMatch(of: item) != nil
      return result + (nested ? "\n" : "\n\n") + piece.words
    }
  }

  private static func spans(_ element: Element, marks: Bool) -> String {
    element.getChildNodes().map { span($0, marks: marks) }.joined()
  }

  private static func span(_ node: Node, marks: Bool) -> String {
    if let text = node as? TextNode { return text.getWholeText() }
    guard let element = node as? Element else { return "" }
    if element.tagName() == "br" { return "\n" }
    let words = spans(element, marks: marks)
    guard marks else { return words }
    switch element.tagName() {
    case "strong", "b": return wrapped(words, "**", "**")
    case "em", "i": return wrapped(words, "*", "*")
    case "s", "del", "strike": return wrapped(words, "~~", "~~")
    case "u": return wrapped(words, "<u>", "</u>")
    case "code": return wrapped(words, "`", "`")
    case "a":
      let address = ((try? element.attr("href")) ?? "").replacing("(", with: "%28")
        .replacing(")", with: "%29").replacing(" ", with: "%20")
      return address.isEmpty ? words : wrapped(words, "[", "](\(address))")
    default: return words
    }
  }

  private static func wrapped(_ words: String, _ open: String, _ close: String) -> String {
    let core = words.trimmed
    guard !core.isEmpty else { return words }
    let lead = words.prefix { $0.isWhitespace }
    let trail = words.dropFirst(lead.count + core.count)
    return "\(lead)\(open)\(core)\(close)\(trail)"
  }
}
