import SwiftUI

enum AnswerText {
  struct Block: Identifiable, Equatable {
    let id: Int
    var text: String
    var items = [String]()
  }

  static let passage = "marginalia-passage"

  static func blocks(_ text: String) -> [Block] {
    text.trimmed.replacing("\r\n", with: "\n").split(separator: /\n\s*\n+/).enumerated().map {
      index, part in
      let lines = part.split(separator: "\n").map(String.init)
      let bullet = /^\s*[-*•]\s+/
      let items = lines.filter { $0.prefixMatch(of: bullet) != nil }
      guard items.count > 1 else {
        return Block(id: index, text: lines.map { heading($0) }.joined(separator: " "))
      }
      let lead = lines.filter { $0.prefixMatch(of: bullet) == nil }.joined(separator: " ")
      return Block(id: index, text: lead, items: items.map { $0.replacing(bullet, with: "") })
    }
  }

  private static func heading(_ line: String) -> String {
    guard let mark = line.prefixMatch(of: /^#{1,6}\s+/) else { return line }
    return "**" + line[mark.range.upperBound...] + "**"
  }

  static func inline(_ text: String) -> AttributedString {
    let whole = text.replacing(/\[([^\]\n]+)\]\([^)\n]*$/) { String($0.1) }
    let cited = whole.replacing(/¶\s?(\d+)(\s*[–-]\s*\d+)?/) { match in
      let label = String(match.0).replacing(/\s/, with: "")
      return "[\(label)](\(passage):\(match.1))"
    }
    return
      (try? AttributedString(
        markdown: cited, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
  }

  static func plain(_ text: String) -> String {
    String(inline(text.replacing(/\s*\n\s*/, with: " ")).characters)
  }

  static func number(_ url: URL) -> Int? {
    guard url.scheme == passage, let number = Int(url.absoluteString.dropFirst(passage.count + 1)),
      number > 0
    else { return nil }
    return number - 1
  }
}

struct AnswerView: View {
  let text: String
  var lead = true
  let jump: (Int) -> Void
  let visit: (URL) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(AnswerText.blocks(text)) { block in
        if !block.text.isEmpty {
          Text(AnswerText.inline(block.text))
            .foregroundStyle(
              lead && block.id > 0 ? AnyShapeStyle(DeskColor.soft) : AnyShapeStyle(DeskColor.ink))
        }
        ForEach(block.items.indices, id: \.self) { index in
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("•").foregroundStyle(DeskColor.muted).accessibilityHidden(true)
            Text(AnswerText.inline(block.items[index]))
          }
        }
      }
    }
    .font(.system(.body, design: .serif)).lineSpacing(5).foregroundStyle(DeskColor.ink)
    .tint(DeskColor.pencil).textSelection(.enabled)
    .environment(
      \.openURL,
      OpenURLAction { url in
        if let index = AnswerText.number(url) {
          jump(index)
        } else if url.host() == nil, url.path.hasPrefix("/read/") {
          visit(AccountReader.root.appending(path: url.path))
        } else if ["http", "https"].contains(url.scheme?.lowercased()) {
          visit(url)
        }
        return .handled
      })
  }
}
