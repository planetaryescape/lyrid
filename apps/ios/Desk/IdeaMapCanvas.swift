import SwiftUI

extension IdeaGraph {
  var slots: [String: Int] {
    guard let current else { return [:] }
    var positions = [current.key: 7]
    let ring = [4, 5, 8, 11, 10, 9, 6, 3]
    let adjacent = Array(nodes.filter { $0.hop == 1 }.prefix(ring.count))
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
  var rowSpan: Int {
    let positions = slots
    guard let low = positions.values.min(), let high = positions.values.max() else { return 1 }
    return max(1, high / 3 - low / 3 + 1)
  }
}

struct IdeaMapCanvas: View {
  let graph: IdeaGraph
  var minRows: Int = 3
  let select: (IdeaGraph.Node) -> Void
  let explain: (IdeaGraph.Edge) -> Void
  let connect: (IdeaGraph.Node, IdeaGraph.Node) -> Void
  private struct TraversedEdge: Equatable {
    let from: String
    let to: String

    func matches(_ edge: IdeaGraph.Edge) -> Bool {
      (edge.a == from && edge.b == to) || (edge.a == to && edge.b == from)
    }
  }

  private struct LayoutSignature: Equatable {
    let centre: String?
    let nodes: [String]
    let edges: [String]

    init(_ graph: IdeaGraph) {
      centre = graph.centre
      nodes = graph.nodes.map { "\($0.key):\($0.hop ?? -1):\($0.label)" }
      edges = graph.edges.map { "\($0.id):\($0.linked ? 1 : 0):\($0.needsAi ? 1 : 0):\($0.phrase)" }
    }
  }

  @Environment(\.verticalSizeClass) private var vertical
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @ScaledMetric(relativeTo: .caption) private var tall = 92.0
  @ScaledMetric(relativeTo: .caption2) private var band = 18.0
  @State private var width = 0.0
  @State private var dragScope = UUID().uuidString
  @State private var displayed: IdeaGraph
  @State private var travel: CGSize = .zero
  @State private var traversed: TraversedEdge?
  @State private var trailTask: Task<Void, Never>?

  init(
    graph: IdeaGraph,
    minRows: Int = 3,
    select: @escaping (IdeaGraph.Node) -> Void,
    explain: @escaping (IdeaGraph.Edge) -> Void,
    connect: @escaping (IdeaGraph.Node, IdeaGraph.Node) -> Void
  ) {
    self.graph = graph
    self.minRows = minRows
    self.select = select
    self.explain = explain
    self.connect = connect
    _displayed = State(initialValue: graph)
  }

  static func travelOffset(from sourceSlot: Int?, to destinationSlot: Int = 7) -> CGSize {
    guard let sourceSlot, sourceSlot != destinationSlot else { return .zero }
    let dCol = Double(destinationSlot % 3 - sourceSlot % 3)
    let dRow = Double(destinationSlot / 3 - sourceSlot / 3)
    let length = hypot(dCol, dRow)
    guard length > 0.01 else { return .zero }
    let distance = min(64.0, max(44.0, length * 44.0))
    return CGSize(
      width: (dCol / length) * distance,
      height: (dRow / length) * distance)
  }

  private var cardTransition: AnyTransition {
    if reduceMotion { return .opacity }
    return .asymmetric(
      insertion: .offset(x: -travel.width, y: -travel.height)
        .combined(with: .scale(scale: 0.92))
        .combined(with: .opacity),
      removal: .offset(x: travel.width, y: travel.height)
        .combined(with: .scale(scale: 0.92))
        .combined(with: .opacity))
  }

  private var captioned: Bool { width >= 180 }
  private var card: Double { vertical == .compact ? tall * 0.84 : tall }
  private var row: Double { card + (captioned ? band : 0) }

  static func caption(from a: CGPoint, _ high: Double, to b: CGPoint, _ low: Double) -> CGPoint {
    let y = (a.y + high / 2 + b.y - low / 2) / 2
    return CGPoint(x: a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y), y: y)
  }

  static func trimmedSegment(from a: CGPoint, sizeA: CGSize, to b: CGPoint, sizeB: CGSize) -> (
    start: CGPoint, end: CGPoint
  ) {
    let dx = b.x - a.x
    let dy = b.y - a.y
    let length = hypot(dx, dy)
    guard length > 0.5 else { return (a, b) }
    func edgeDistance(_ size: CGSize) -> Double {
      let halfW = size.width / 2 + 4
      let halfH = size.height / 2 + 4
      let tx = abs(dx) > 0.001 ? halfW / abs(dx) : .infinity
      let ty = abs(dy) > 0.001 ? halfH / abs(dy) : .infinity
      return min(min(tx, ty) * length, length * 0.48)
    }
    let trimA = edgeDistance(sizeA)
    let trimB = edgeDistance(sizeB)
    let ux = dx / length
    let uy = dy / length
    return (
      CGPoint(x: a.x + ux * trimA, y: a.y + uy * trimA),
      CGPoint(x: b.x - ux * trimB, y: b.y - uy * trimB)
    )
  }

  static func intermediateBlocked(from a: Int, to b: Int, occupied: Set<Int>) -> Bool {
    let rowA = a / 3
    let colA = a % 3
    let rowB = b / 3
    let colB = b % 3
    if colA == colB && abs(rowA - rowB) > 1 {
      let low = min(rowA, rowB)
      let high = max(rowA, rowB)
      for r in (low + 1)..<high where occupied.contains(r * 3 + colA) { return true }
    }
    if rowA == rowB && abs(colA - colB) > 1 {
      let low = min(colA, colB)
      let high = max(colA, colB)
      for c in (low + 1)..<high where occupied.contains(rowA * 3 + c) { return true }
    }
    if abs(rowA - rowB) == 2 && abs(colA - colB) == 2 {
      let mid = ((rowA + rowB) / 2) * 3 + (colA + colB) / 2
      if occupied.contains(mid) { return true }
    }
    return false
  }

  static func detourControl(
    from a: Int, to b: Int, start: CGPoint, end: CGPoint, midSize: CGSize, rowGap: Double
  ) -> CGPoint {
    let midX = (start.x + end.x) / 2
    let midY = (start.y + end.y) / 2
    if a % 3 == b % 3 {
      let col = a % 3
      let direction: Double = col == 2 ? 1 : -1
      let clearX = midSize.width + 4
      return CGPoint(x: midX + direction * clearX, y: midY)
    }
    if a / 3 == b / 3 {
      let clearY = midSize.height + rowGap
      return CGPoint(x: midX, y: midY - clearY)
    }
    let dx = end.x - start.x
    let dy = end.y - start.y
    let len = max(1, hypot(dx, dy))
    let nx = -dy / len
    let ny = dx / len
    let extent = abs(nx) * (midSize.width / 2) + abs(ny) * (midSize.height / 2)
    let clear = 2 * (extent + 10)
    return CGPoint(x: midX + nx * clear, y: midY + ny * clear)
  }

  private func height(_ slot: Int) -> Double { card - (slot == 7 ? 6 : 16) }

  private func cardWidth(_ slot: Int) -> Double {
    max(44, width - (slot == 7 ? 6 : 14))
  }

  private func cardSize(_ slot: Int) -> CGSize {
    CGSize(width: cardWidth(slot), height: height(slot))
  }

  var body: some View {
    let slots = displayed.slots
    let occupied = Set(slots.values)
    let top = (slots.values.min() ?? 7) / 3
    let bottom = (slots.values.max() ?? 7) / 3
    let actualRows = max(1, bottom - top + 1)
    let displayRows = max(minRows, actualRows)
    let verticalOffset = Double(displayRows - actualRows) * row / 2
    let point: (Int) -> CGPoint = { slot in
      CGPoint(
        x: (CGFloat(slot % 3) + 0.5) * width,
        y: verticalOffset + (Double(slot / 3 - top) + 0.5) * row)
    }
    ZStack {
      Canvas { context, _ in
        for edge in displayed.edges {
          guard let a = slots[edge.a], let b = slots[edge.b] else { continue }
          let pointA = point(a)
          let pointB = point(b)
          let segment = Self.trimmedSegment(
            from: pointA, sizeA: cardSize(a), to: pointB, sizeB: cardSize(b))
          var line = Path()
          if Self.intermediateBlocked(from: a, to: b, occupied: occupied) {
            let midSlot = ((a / 3 + b / 3) / 2) * 3 + (a % 3 + b % 3) / 2
            let control = Self.detourControl(
              from: a, to: b, start: segment.start, end: segment.end,
              midSize: cardSize(midSlot), rowGap: captioned ? band : 10)
            line.move(to: segment.start)
            line.addQuadCurve(to: segment.end, control: control)
          } else {
            line.move(to: segment.start)
            line.addLine(to: segment.end)
          }
          let isTraversed = !reduceMotion && (traversed?.matches(edge) ?? false)
          let alpha: Double =
            isTraversed
            ? 0.92
            : edge.linked ? 0.65 : (a == 7 || b == 7 ? 0.42 : 0.22)
          context.stroke(
            line, with: .color(DeskColor.ink.opacity(alpha)),
            style: StrokeStyle(
              lineWidth: isTraversed ? 2.2 : (edge.linked ? 1.5 : 1),
              lineCap: .round,
              dash: isTraversed ? [] : (edge.needsAi ? [3, 4] : [])))
          if edge.linked || isTraversed {
            let dotSize: Double = isTraversed ? 5 : 4
            for tip in [segment.start, segment.end] {
              let dot = CGRect(
                x: tip.x - dotSize / 2, y: tip.y - dotSize / 2, width: dotSize, height: dotSize)
              context.fill(Path(ellipseIn: dot), with: .color(DeskColor.ink.opacity(alpha)))
            }
          }
        }
        if captioned {
          for caption in displayed.captions(slots) {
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
            context.fill(Path(roundedRect: box, cornerRadius: 4), with: .color(DeskColor.page))
            context.draw(text, in: box.insetBy(dx: 4, dy: 0))
          }
        }
      }
      .id(displayed.centre)
      .transition(.opacity)
      .accessibilityHidden(true)
      ForEach(displayed.nodes) { node in
        if let slot = slots[node.key] {
          idea(node, slot: slot, slots: slots)
            .position(point(slot))
            .transition(cardTransition)
        }
      }
    }
    .frame(maxWidth: .infinity).frame(height: Double(displayRows) * row)
    .onChange(of: LayoutSignature(graph)) { _, _ in
      let previousCentre = displayed.centre
      let nextCentre = graph.centre
      if previousCentre != nextCentre {
        let sourceSlot = nextCentre.flatMap { displayed.slots[$0] }
        travel = reduceMotion ? .zero : Self.travelOffset(from: sourceSlot, to: 7)
        trailTask?.cancel()
        if !reduceMotion, let previousCentre, let nextCentre {
          traversed = TraversedEdge(from: previousCentre, to: nextCentre)
          trailTask = Task {
            try? await Task.sleep(for: .milliseconds(460))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.28)) {
              traversed = nil
            }
          }
        } else {
          traversed = nil
        }
      } else {
        travel = .zero
      }
      withAnimation(reduceMotion ? nil : .spring(duration: 0.38, bounce: 0.08)) {
        displayed = graph
      }
    }
    .onDisappear {
      trailTask?.cancel()
      trailTask = nil
      traversed = nil
    }
    .onGeometryChange(for: Double.self) { $0.size.width / 3 } action: { width = $0 }
  }

  private func idea(_ node: IdeaGraph.Node, slot: Int, slots: [String: Int]) -> some View {
    let isCentre = slot == 7
    let isOuter = node.hop == 2
    return Button {
      if !reduceMotion, slot != 7 {
        travel = Self.travelOffset(from: slot, to: 7)
      }
      select(node)
    } label: {
      VStack(spacing: 4) {
        Image(systemName: node.symbol)
          .font(isCentre ? .callout.weight(.medium) : .caption)
          .foregroundStyle(
            isOuter
              ? DeskColor.muted
              : node.kind == "note" || node.kind == "highlight"
                ? MarkColor.pen
                : node.kind == "answer" ? DeskColor.pencil : DeskColor.ink)
        Text(node.label.isEmpty ? node.title : node.label)
          .font(
            .system(
              isCentre ? .subheadline : .caption,
              design: node.kind == "answer" ? .default : .serif,
              weight: isCentre ? .semibold : .regular)
          )
          .lineLimit(isCentre && vertical != .compact ? 3 : 2)
          .multilineTextAlignment(.center)
          .foregroundStyle(isOuter ? DeskColor.muted : DeskColor.ink)
      }
      .padding(.horizontal, 6)
      .frame(width: cardWidth(slot), height: height(slot))
      .background(
        isOuter ? DeskColor.page : DeskColor.surface,
        in: RoundedRectangle(cornerRadius: isCentre ? 14 : 11, style: .continuous))
      .overlay {
        RoundedRectangle(cornerRadius: isCentre ? 14 : 11, style: .continuous)
          .strokeBorder(
            isCentre
              ? DeskColor.ink.opacity(0.55)
              : isOuter ? DeskColor.rule.opacity(0.55) : DeskColor.rule.opacity(0.9),
            lineWidth: isCentre ? 1.5 : 1)
      }
      .shadow(
        color: isCentre ? Color.black.opacity(0.14) : .clear,
        radius: isCentre ? 8 : 0, y: isCentre ? 3 : 0)
      .contentShape(RoundedRectangle(cornerRadius: isCentre ? 14 : 11, style: .continuous))
    }
    .buttonStyle(IdeaCardButtonStyle(reduceMotion: reduceMotion))
    .zIndex(isCentre ? 2 : isOuter ? 0 : 1)
    .accessibilityLabel("\(node.title). \(node.label)")
    .accessibilityAddTraits(isCentre ? .isSelected : [])
    .accessibilityHint(isCentre ? "Read this idea" : "Show this idea and its connections")
    .accessibilitySortPriority(isCentre ? 3 : node.hop == 1 ? 2 : 1)
    .contextMenu { connections(node) }
    .draggable(dragScope + String(slot))
    .dropDestination(for: String.self) { items, _ in
      guard let token = items.first,
        let source = displayed.nodes.first(where: { candidate in
          slots[candidate.key].map { dragScope + String($0) == token } ?? false
        }), source.key != node.key
      else { return false }
      connect(source, node)
      return true
    }
  }

  private func connections(_ node: IdeaGraph.Node) -> some View {
    let edges: [IdeaGraph.Edge] = displayed.edges.filter { edge in
      edge.a == node.key || edge.b == node.key
    }
    return ForEach(edges) { edge in
      let key = edge.a == node.key ? edge.b : edge.a
      if let other = displayed.node(key) {
        Button("Why it connects to \(other.label.isEmpty ? other.title : other.label)") {
          explain(edge)
        }
      }
    }
  }
}

private struct IdeaCardButtonStyle: ButtonStyle {
  let reduceMotion: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
      .animation(reduceMotion ? nil : .spring(duration: 0.16, bounce: 0.2), value: configuration.isPressed)
  }
}
