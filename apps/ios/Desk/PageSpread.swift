import SwiftUI

struct PageSpread: Equatable {
  static let gap = 28.0
  private static let edge = 24.0
  let text: Double
  var column = 0.0
  var centred = false
  var map = false

  init(width: Double, choice: Double, beside: Bool, regular: Bool) {
    guard regular, width >= 800 else {
      text = choice
      return
    }
    guard beside else {
      text = choice
      map = (width - choice) / 2 >= ParagraphMap.room
      return
    }
    let gutter = (width - choice) / 2 - Self.gap - Self.edge
    if gutter >= 220 {
      text = choice
      column = min(300, gutter)
      centred = true
      map = true
    } else {
      column = width >= 1000 ? 280 : 236
      text = min(choice, width - 2 * Self.edge - Self.gap - column)
      map = (width - text - Self.gap - column) / 2 >= ParagraphMap.room
    }
  }

  var side: Double { column > 0 ? column + Self.gap : 0 }
  var lead: Double { centred ? side : 0 }
  var wide: Bool { column > 0 }
}

struct SpreadRow: Layout {
  let column: Double

  private func sizes(_ width: Double, _ subviews: Subviews) -> [CGSize] {
    let text = subviews[0].sizeThatFits(
      ProposedViewSize(width: max(0, width - column - PageSpread.gap), height: nil))
    let rest = subviews.dropFirst().map {
      $0.sizeThatFits(ProposedViewSize(width: column, height: text.height))
    }
    return [text] + rest
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.replacingUnspecifiedDimensions().width
    return CGSize(width: width, height: sizes(width, subviews).map(\.height).max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let text = sizes(bounds.width, subviews)[0]
    subviews[0].place(
      at: bounds.origin, proposal: ProposedViewSize(width: text.width, height: text.height))
    for side in subviews.dropFirst() {
      side.place(
        at: CGPoint(x: bounds.maxX - column, y: bounds.minY),
        proposal: ProposedViewSize(width: column, height: text.height))
    }
  }
}

struct SideNotes: View {
  private struct Entry: Identifiable {
    let index: Int
    let note: Beside
    var id: String { "\(index)-\(note.id)" }
  }

  let story: Story
  let indices: [Int]
  let conversations: Conversations
  let panels: ReaderPanels

  private var notes: [Entry] {
    indices.flatMap { index in story.beside(index).map { Entry(index: index, note: $0) } }
  }

  var body: some View {
    let notes = notes
    if !notes.isEmpty {
      ViewThatFits(in: .vertical) {
        ForEach(Array(stride(from: notes.count, through: 1, by: -1)), id: \.self) { shown in
          VStack(alignment: .leading, spacing: 10) {
            ForEach(notes.prefix(shown)) { entry in
              BesideNote(
                note: entry.note, index: entry.index, conversations: conversations, panels: panels,
                short: true)
            }
            more(notes.dropFirst(shown).map(\.index))
          }
          .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .topLeading)
      .accessibilityElement(children: .contain).accessibilityIdentifier("beside")
    }
  }

  private func more(_ hidden: [Int]) -> some View {
    ForEach(indices.filter(hidden.contains), id: \.self) { index in
      let count = hidden.count { $0 == index }
      Button(indices.count > 1 ? "\(count) more at ¶\(index + 1)" : "\(count) more here") {
        panels.show(.passage(Passage(id: index)))
      }
      .font(.caption).foregroundStyle(DeskColor.muted).buttonStyle(RoomyButton())
    }
  }
}
