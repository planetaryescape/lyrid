import SwiftUI

extension IdeaGraph {
  var slots: [String: Int] {
    guard let current else { return [:] }
    var positions = [current.key: 7]
    let adjacent = nodes.filter { $0.hop == 1 }
    let ring = [4, 5, 8, 11, 10, 9, 6, 3]
    for (index, node) in adjacent.enumerated() {
      positions[node.key] = ring[index * ring.count / adjacent.count]
    }
    var available = (0..<15).filter { !positions.values.contains($0) }
    for node in nodes where positions[node.key] == nil {
      let nearby = edges.compactMap { edge in
        edge.a == node.key ? positions[edge.b] : edge.b == node.key ? positions[edge.a] : nil
      }
      func distance(_ slot: Int) -> Int {
        nearby.reduce(0) { $0 + abs($1 / 3 - slot / 3) + abs($1 % 3 - slot % 3) }
      }
      if let best = available.min(by: { distance($0) < distance($1) }) {
        positions[node.key] = best
        available.removeAll { $0 == best }
      }
    }
    return positions
  }
}

struct IdeaMapCanvas: View {
  let graph: IdeaGraph
  let select: (IdeaGraph.Node) -> Void
  let explain: (IdeaGraph.Edge) -> Void
  let connect: (IdeaGraph.Node, IdeaGraph.Node) -> Void
  @Environment(\.verticalSizeClass) private var vertical
  @ScaledMetric(relativeTo: .caption) private var tall = 98.0
  @ScaledMetric(relativeTo: .caption2) private var band = 18.0
  @State private var width = 0.0
  @State private var dragScope = UUID().uuidString

  private var captioned: Bool { width >= 180 }
  private var card: Double { vertical == .compact ? tall * 0.84 : tall }
  private var row: Double { card + (captioned ? band : 0) }

  static func caption(from a: CGPoint, _ high: Double, to b: CGPoint, _ low: Double) -> CGPoint {
    let y = (a.y + high / 2 + b.y - low / 2) / 2
    return CGPoint(x: a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y), y: y)
  }

  private func height(_ slot: Int) -> Double { card - (slot == 7 ? 8 : 18) }

  var body: some View {
    let slots = graph.slots
    let top = (slots.values.min() ?? 7) / 3
    let bottom = (slots.values.max() ?? 7) / 3
    let point: (Int) -> CGPoint = { slot in
      CGPoint(x: (CGFloat(slot % 3) + 0.5) * width, y: (Double(slot / 3 - top) + 0.5) * row)
    }
    ZStack {
      Canvas { context, _ in
        for edge in graph.edges {
          guard let a = slots[edge.a], let b = slots[edge.b] else { continue }
          var line = Path()
          line.move(to: point(a))
          line.addLine(to: point(b))
          let alpha: Double = edge.linked ? 0.65 : (a == 7 || b == 7 ? 0.4 : 0.2)
          context.stroke(
            line, with: .color(DeskColor.ink.opacity(alpha)),
            style: StrokeStyle(
              lineWidth: edge.linked ? 1.5 : 1, dash: edge.needsAi ? [3, 4] : []))
        }
        if captioned {
          for caption in graph.captions(slots) {
            let above = min(caption.from, caption.to)
            let below = max(caption.from, caption.to)
            let text = context.resolve(
              Text(caption.text).font(.caption2).foregroundStyle(DeskColor.muted))
            let size = text.measure(in: CGSize(width: width - 16, height: band))
            let middle = Self.caption(
              from: point(above), height(above), to: point(below), height(below))
            let box = CGRect(
              x: middle.x - size.width / 2 - 4, y: middle.y - size.height / 2,
              width: size.width + 8, height: size.height)
            context.fill(Path(box), with: .color(DeskColor.page))
            context.draw(text, in: box.insetBy(dx: 4, dy: 0))
          }
        }
      }.accessibilityHidden(true)
      ForEach(graph.nodes) { node in
        if let slot = slots[node.key] {
          idea(node, slot: slot, width: width, slots: slots)
            .position(point(slot))
        }
      }
    }
    .frame(maxWidth: .infinity).frame(height: Double(bottom - top + 1) * row)
    .onGeometryChange(for: Double.self) { $0.size.width / 3 } action: { width = $0 }
  }

  private func idea(_ node: IdeaGraph.Node, slot: Int, width: CGFloat, slots: [String: Int])
    -> some View
  {
    Button {
      select(node)
    } label: {
      VStack(spacing: 3) {
        Image(systemName: node.symbol)
          .font(.callout)
          .foregroundStyle(
            node.hop == 2
              ? DeskColor.muted
              : node.kind == "note" || node.kind == "highlight" ? MarkColor.pen : DeskColor.ink)
        Text(node.label.isEmpty ? node.title : node.label)
          .font(
            .system(
              slot == 7 ? .subheadline : .caption,
              design: node.kind == "answer" ? .default : .serif,
              weight: slot == 7 ? .semibold : .regular)
          )
          .lineLimit(slot == 7 && vertical != .compact ? 3 : 2).multilineTextAlignment(.center)
          .foregroundStyle(node.hop == 2 ? DeskColor.muted : DeskColor.ink)
      }
      .frame(width: max(44, width - (slot == 7 ? 4 : 16)), height: height(slot))
      .background(DeskColor.page, in: .rect(cornerRadius: 12))
      .overlay {
        if slot == 7 {
          RoundedRectangle(cornerRadius: 12).stroke(DeskColor.ink.opacity(0.6), lineWidth: 1)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(node.title). \(node.label)")
    .accessibilityAddTraits(slot == 7 ? .isSelected : [])
    .accessibilityHint(slot == 7 ? "Read this idea" : "Show this idea and its connections")
    .accessibilitySortPriority(slot == 7 ? 3 : node.hop == 1 ? 2 : 1)
    .contextMenu { connections(node) }
    .draggable(dragScope + String(slot))
    .dropDestination(for: String.self) { items, _ in
      guard let token = items.first,
        let source = graph.nodes.first(where: { candidate in
          slots[candidate.key].map { dragScope + String($0) == token } ?? false
        }), source.key != node.key
      else { return false }
      connect(source, node)
      return true
    }
  }

  private func connections(_ node: IdeaGraph.Node) -> some View {
    let edges: [IdeaGraph.Edge] = graph.edges.filter { edge in
      edge.a == node.key || edge.b == node.key
    }
    return ForEach(edges) { edge in
      let key = edge.a == node.key ? edge.b : edge.a
      if let other = graph.node(key) {
        Button("Why it connects to \(other.label.isEmpty ? other.title : other.label)") {
          explain(edge)
        }
      }
    }
  }
}
