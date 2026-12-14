import SwiftUI

enum AnswerText {
  struct Block: Identifiable, Equatable {
    let id: Int
    var text: String
    var items = [String]()
    var marks = [String]()
  }

  static let passage = "marginalia-passage"

  static func blocks(_ text: String) -> [Block] {
    var blocks = [Block]()
    var fresh = true
    func open() {
      if fresh { blocks.append(Block(id: blocks.count, text: "")) }
      fresh = false
    }
    for line in text.trimmed.replacing("\r\n", with: "\n").components(separatedBy: "\n") {
      if line.trimmed.isEmpty {
        fresh = true
      } else if let mark = line.prefixMatch(of: /\s*#{1,6}\s+/) {
        let words = line[mark.range.upperBound...].replacing(/(\*\*|\s+#+\s*$)/, with: "")
        blocks.append(Block(id: blocks.count, text: "**" + words + "**"))
        fresh = true
      } else if let mark = line.prefixMatch(of: /\s*(?:[-*•]|(\d{1,2})[.)])\s+/) {
        open()
        blocks[blocks.count - 1].items.append(String(line[mark.range.upperBound...]))
        blocks[blocks.count - 1].marks.append(mark.1.map { "\($0)." } ?? "•")
      } else {
        open()
        let last = blocks.count - 1
        if let item = blocks[last].items.indices.last {
          blocks[last].items[item] += " " + line.trimmed
        } else {
          blocks[last].text += (blocks[last].text.isEmpty ? "" : " ") + line
        }
      }
    }
    return blocks
  }

  static func inline(_ text: String) -> AttributedString {
    let whole = text.replacing(/\[([^\]\n]+)\]\([^)\n]*$/) { String($0.1) }
    let cited = whole.replacing(/¶\s?(\d+)(\s*[–-]\s*\d+)?/) { match in
      let label = String(match.0).replacing(/\s/, with: "")
      return "[\(label)](\(passage):\(match.1))"
    }
    guard
      var written = try? AttributedString(
        markdown: cited, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    else { return AttributedString(text) }
    for run in written.runs where run.link != nil {
      written[run.range].underlineStyle = .single
    }
    return written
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
            Text(block.marks[index]).foregroundStyle(DeskColor.muted)
              .accessibilityHidden(block.marks[index] == "•")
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
