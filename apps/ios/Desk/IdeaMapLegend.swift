import SwiftUI

extension IdeaGraph.Edge {
  var phrase: String {
    guard let first = reasons.first else { return "" }
    let text =
      switch first.type {
      case "linked": "you linked these"
      case "connection": "Marginalia noticed"
      case "article": first.text.hasPrefix("From") ? "from this article" : "same article"
      case "similar": "close in meaning"
      case "tag":
        first.text.hasPrefix("Shared tag")
          ? "shared tag" + first.text.dropFirst("Shared tag".count) : first.text
      default: first.text
      }
    return reasons.count > 1 ? "\(text) +\(reasons.count - 1)" : text
  }
}

extension IdeaGraph {
  struct Caption: Equatable {
    let edge: String
    let text: String
    let from: Int
    let to: Int
  }

  var kinds: [String] {
    Node.kinds.filter { kind in nodes.contains { $0.kind == kind } }
  }

  func captions(_ slots: [String: Int]) -> [Caption] {
    let near = Set(nodes.filter { $0.hop != 2 }.map(\.key))
    var taken = Set<[Int]>()
    return edges.filter { near.contains($0.a) && near.contains($0.b) && !$0.reasons.isEmpty }
      .sorted { ($0.a == centre || $0.b == centre) && $1.a != centre && $1.b != centre }
      .compactMap { edge in
        guard let a = slots[edge.a], let b = slots[edge.b], abs(a / 3 - b / 3) == 1,
          abs(a % 3 - b % 3) < 2, taken.insert([a / 3 + b / 3, a % 3 + b % 3]).inserted
        else { return nil }
        return Caption(edge: edge.id, text: edge.phrase, from: a, to: b)
      }
  }
}

struct IdeaMapLegend: View {
  let kinds: [String]

  var body: some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: 150), spacing: 16, alignment: .leading)],
      alignment: .leading, spacing: 6
    ) {
      ForEach(kinds, id: \.self) { kind in
        Label(
          IdeaGraph.Node.title(kind), systemImage: IdeaGraph.Node.symbol(kind))
      }
      Text("Larger: the idea you’re on")
      Text("Faint: two steps away")
    }
    .font(.caption).foregroundStyle(DeskColor.muted)
    .accessibilityElement(children: .combine)
  }
}
