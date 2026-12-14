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

struct SideNotes: View {
  let story: Story
  let indices: [Int]
  let conversations: Conversations
  let panels: ReaderPanels

  private var notes: [(index: Int, note: Beside)] {
    indices.flatMap { index in story.beside(index).map { (index, $0) } }
  }

  var body: some View {
    let notes = notes
    if let last = notes.last {
      ViewThatFits(in: .vertical) {
        ForEach(Array(stride(from: notes.count, through: 1, by: -1)), id: \.self) { shown in
          VStack(alignment: .leading, spacing: 10) {
            ForEach(notes.prefix(shown), id: \.note.id) { entry in
              BesideNote(
                note: entry.note, index: entry.index, conversations: conversations, panels: panels)
            }
            if shown < notes.count {
              Button("\(notes.count - shown) more here") {
                panels.show(.passage(Passage(id: last.index)))
              }
              .font(.caption).foregroundStyle(DeskColor.muted).buttonStyle(RoomyButton())
            }
          }
          .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .topLeading)
      .accessibilityElement(children: .contain).accessibilityIdentifier("beside")
    }
  }
}
