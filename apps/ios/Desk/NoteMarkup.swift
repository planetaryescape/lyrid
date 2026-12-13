import Foundation
import SwiftSoup

enum NoteMarkup {
  private static let rules: [(Regex<(Substring, Substring)>, String)] = [
    (/\*\*([^*\n]+)\*\*/, "strong"), (/\*([^*\n]+)\*/, "em"), (/~~([^~\n]+)~~/, "s"),
    (/`([^`\n]+)`/, "code"),
  ]

  static func html(_ text: String) -> String {
    var blocks = [String]()
    var lines = [String]()
    var list: (tag: String, items: [String])?

    func closeList() {
      if let open = list {
        blocks.append(
          "<\(open.tag)>" + open.items.map { "<li><p>\($0)</p></li>" }.joined() + "</\(open.tag)>")
      }
      list = nil
    }
    func closeLines() {
      if !lines.isEmpty { blocks.append("<p>" + lines.joined(separator: "<br>") + "</p>") }
      lines = []
    }
    func add(_ item: Substring, to tag: String) {
      closeLines()
      if list?.tag != tag { closeList() }
      list = (tag, (list?.items ?? []) + [inline(item)])
    }

    for line in text.components(separatedBy: "\n") {
      if let item = line.prefixMatch(of: /\s*[-•]\s+/) {
        add(line[item.range.upperBound...], to: "ul")
      } else if let item = line.prefixMatch(of: /\s*\d+[.)]\s+/) {
        add(line[item.range.upperBound...], to: "ol")
      } else if let mark = line.prefixMatch(of: /#{1,6}\s+/) {
        closeList()
        closeLines()
        blocks.append("<h3>\(inline(line[mark.range.upperBound...]))</h3>")
      } else if let mark = line.prefixMatch(of: />\s?/) {
        closeList()
        closeLines()
        blocks.append("<blockquote><p>\(inline(line[mark.range.upperBound...]))</p></blockquote>")
      } else {
        closeList()
        lines.append(inline(line[...]))
      }
    }
    closeList()
    closeLines()
    return blocks.joined()
  }

  static func plain(_ text: String) -> String {
    let lines = text.components(separatedBy: "\n").map { line in
      rules.reduce(line.replacing(/^(#{1,6}\s+|>\s?)/, with: "")) { result, rule in
        result.replacing(rule.0) { String($0.1) }
      }
    }
    return lines.joined(separator: "\n").trimmed
  }

  static func text(_ html: String) -> String {
    guard let body = try? SwiftSoup.parseBodyFragment(html).body() else { return html }
    return written(body).replacing(/\n{3,}/, with: "\n\n").trimmed
  }

  private static func inline(_ text: Substring) -> String {
    let safe = text.replacing("&", with: "&amp;").replacing("<", with: "&lt;")
      .replacing(">", with: "&gt;")
    return rules.reduce(String(safe)) { result, rule in
      result.replacing(rule.0) { "<\(rule.1)>\($0.1)</\(rule.1)>" }
    }
  }

  private static func written(_ element: Element) -> String {
    var result = ""
    for (index, node) in element.getChildNodes().enumerated() {
      if let text = node as? TextNode {
        result += text.getWholeText()
      } else if let child = node as? Element {
        let inner = written(child)
        switch child.tagName() {
        case "strong", "b": result += "**\(inner)**"
        case "em", "i": result += "*\(inner)*"
        case "s", "del", "strike": result += "~~\(inner)~~"
        case "code": result += "`\(inner)`"
        case "br": result += "\n"
        case "h1", "h2", "h3", "h4", "h5", "h6": result += "### \(inner.trimmed)\n"
        case "blockquote":
          result += inner.trimmed.components(separatedBy: "\n").map { "> " + $0 }
            .joined(separator: "\n") + "\n"
        case "li":
          let ordered = element.tagName() == "ol"
          result += (ordered ? "\(index + 1). " : "- ") + inner.trimmed + "\n"
        case "p", "div", "ul", "ol": result += inner + (inner.hasSuffix("\n") ? "" : "\n")
        default: result += inner
        }
      }
    }
    return result
  }
}
