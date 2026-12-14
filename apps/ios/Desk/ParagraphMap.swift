import SwiftUI

struct ParagraphMap: View {
  static let room = 96.0
  private static let width = 34.0

  let story: Story
  let current: Int
  let visible: ClosedRange<Int>?
  let jump: (Int) -> Void
  let glide: (Int) -> Void
  @State private var held: Int?

  private struct Bar {
    let share: Double
    let heading: Bool
    let kind: Color?
    let marked: Bool
    let asked: Bool
  }

  private var bars: [Bar] {
    let longest = Double(max(1, story.paragraphs.map(\.utf16.count).max() ?? 1))
    let remarks = Dictionary(grouping: story.remarks ?? [], by: \.paragraph)
    let marked = story.markedParagraphs
    let asked = Set((story.threads ?? []).compactMap(\.paragraph))
    return story.paragraphs.indices.map { index in
      var heading = false
      if case .heading = story.looks?[index]?.block { heading = true }
      return Bar(
        share: heading ? 1 : max(0.18, 0.9 * Double(story.paragraphs[index].utf16.count) / longest),
        heading: heading, kind: remarks[index]?.first.map { Color(uiColor: $0.tint) },
        marked: marked.contains(index), asked: asked.contains(index))
    }
  }

  var body: some View {
    GeometryReader { space in
      let bars = bars
      let height = min(space.size.height - 120, Double(bars.count) * 6)
      let pitch = height / Double(max(1, bars.count))
      if bars.count >= 4, pitch > 0 {
        Canvas { context, _ in draw(bars, pitch: pitch, in: &context) }
          .frame(width: Self.width + 34, height: height + 12)
          .contentShape(Rectangle())
          .gesture(
            DragGesture(minimumDistance: 0)
              .onChanged { held = index(at: $0.location.y, pitch: pitch, count: bars.count) }
              .onEnded { value in
                held = nil
                jump(index(at: value.location.y, pitch: pitch, count: bars.count))
              }
          )
          .overlay(alignment: .topLeading) {
            if let held { preview(held).offset(x: Self.width + 44, y: Double(held) * pitch - 30) }
          }
          .accessibilityElement().accessibilityIdentifier("paragraph-map")
          .accessibilityLabel("Paragraph map")
          .accessibilityValue(spoken).accessibilityHint("Double-tap to go to this paragraph")
          .accessibilityAdjustableAction { direction in
            glide(min(bars.count - 1, max(0, current + (direction == .increment ? 1 : -1))))
          }
          .accessibilityAction { jump(current) }
          .position(x: 14 + (Self.width + 34) / 2, y: space.size.height / 2)
      }
    }
  }

  private var spoken: String {
    guard story.paragraphs.indices.contains(current) else { return "" }
    let words = story.paragraphs[current].split(separator: " ").prefix(12).joined(separator: " ")
    return
      "Paragraph \(current + 1) of \(story.paragraphs.count). \(words). About \(story.minutes(from: current)) min left"
  }

  private func index(at y: Double, pitch: Double, count: Int) -> Int {
    min(count - 1, max(0, Int((y - 6) / pitch)))
  }

  private func preview(_ index: Int) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text("¶\(index + 1)").font(.caption.monospacedDigit()).foregroundStyle(DeskColor.muted)
      Text(story.paragraphs[index]).font(.footnote).lineLimit(3).foregroundStyle(DeskColor.soft)
    }
    .padding(12).frame(width: 230, alignment: .leading).floating()
    .allowsHitTesting(false)
  }

  private func draw(_ bars: [Bar], pitch: Double, in context: inout GraphicsContext) {
    let left = 12.0
    let top = 6.0
    if let visible {
      let frame = CGRect(
        x: left - 5, y: top + Double(visible.lowerBound) * pitch - 3, width: Self.width + 10,
        height: Double(visible.count) * pitch + 6)
      context.fill(Path(roundedRect: frame, cornerRadius: 5), with: .color(DeskColor.chip))
    }
    let thickness = max(1, min(2.5, pitch * 0.55))
    for (index, bar) in bars.enumerated() {
      let middle = top + (Double(index) + 0.5) * pitch
      let here = index == current || index == held
      let line = CGRect(
        x: left, y: middle - thickness / 2, width: bar.share * Self.width, height: thickness)
      context.fill(
        Path(roundedRect: line, cornerRadius: thickness / 2),
        with: .color(
          here ? DeskColor.ink : DeskColor.muted.opacity(bar.heading ? 1 : 0.8)))
      if let kind = bar.kind {
        context.fill(
          Path(ellipseIn: CGRect(x: left + Self.width + 4, y: middle - 2.5, width: 5, height: 5)),
          with: .color(kind))
      }
      if bar.marked {
        context.fill(
          Path(CGRect(x: left + Self.width + 12, y: middle - 1, width: 7, height: 2)),
          with: .color(MarkColor.named("cobalt")))
      }
      if bar.asked {
        context.fill(
          Path(ellipseIn: CGRect(x: left - 10, y: middle - 2, width: 4, height: 4)),
          with: .color(DeskColor.pencil))
      }
    }
  }
}
