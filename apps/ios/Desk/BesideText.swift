import SwiftUI

enum Beside: Identifiable {
  case own(String)
  case note(AccountNote)
  case remark(Annotation)
  case thread(AnswerThread)
  case kept(String)
  case pencil(String)

  var id: String {
    switch self {
    case .own: "own"
    case .note(let note): "note:" + note._id
    case .remark(let remark): "remark:" + remark.id
    case .thread(let thread): "thread:" + thread.id
    case .kept: "kept"
    case .pencil: "pencil"
    }
  }
}

extension Story {
  func beside(_ index: Int) -> [Beside] {
    var all = [Beside]()
    if let note = notes[index] { all.append(.own(note)) }
    all += accountNotes(at: index).map(Beside.note)
    all += remarks(at: index).map(Beside.remark)
    all += threads(beside: index).map(Beside.thread)
    if let kept = keptAnswers?[index] { all.append(.kept(kept)) }
    if let remark = pencil?[index] { all.append(.pencil(remark)) }
    return all
  }
}

struct BesideText: View {
  let story: Story
  let index: Int
  let conversations: Conversations
  let panels: ReaderPanels

  var body: some View {
    ForEach(story.beside(index)) { note in
      BesideNote(note: note, index: index, conversations: conversations, panels: panels)
    }
  }
}

struct BesideNote: View {
  let note: Beside
  let index: Int
  let conversations: Conversations
  let panels: ReaderPanels
  var short = false

  var body: some View {
    switch note {
    case .own(let words):
      if short {
        Button {
          panels.show(.passage(Passage(id: index)))
        } label: {
          own(words).lineLimit(8)
        }
        .buttonStyle(.plain).accessibilityHint("Opens the passage")
      } else {
        own(words)
      }
    case .note(let note): NoteRow(note: note) { panels.show(.note(NoteDraft(note: note))) }
    case .remark(let remark): AnnotationNote(remark: remark) { panels.show(.remark(remark)) }
    case .thread(let thread):
      ThreadNote(thread: thread, working: conversations.working(thread.id)) {
        panels.show(.passage(Passage(id: index, answer: thread.id)))
      }
    case .kept(let kept): pencil(AnswerText.plain(kept), label: "Marginalia’s answer", lines: 5)
    case .pencil(let remark): pencil(remark, label: "Marginalia", lines: 4)
    }
  }

  private func own(_ note: String) -> some View {
    Text(note).font(.callout).padding(.leading, 12)
      .overlay(alignment: .leading) { Rectangle().fill(MarkColor.named("cobalt")).frame(width: 2) }
      .accessibilityLabel("Your note: \(note)")
  }

  private func pencil(_ text: String, label: String, lines: Int) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(label).font(.caption).foregroundStyle(DeskColor.muted)
      Text(text).font(.system(.footnote, design: .serif)).lineLimit(lines)
        .foregroundStyle(DeskColor.pencil)
    }
    .padding(.leading, 14)
    .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 2) }
    .accessibilityElement(children: .combine)
  }
}
