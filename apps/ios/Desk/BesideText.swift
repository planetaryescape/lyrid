import SwiftUI

struct BesideText: View {
  let story: Story
  let index: Int
  let conversations: Conversations
  let panels: ReaderPanels

  var body: some View {
    if let note = story.notes[index] {
      own(note)
    }
    ForEach(story.accountNotes(at: index), id: \._id) { note in
      NoteRow(note: note) { panels.show(.note(NoteDraft(note: note))) }
    }
    ForEach(story.remarks(at: index)) { remark in
      AnnotationNote(remark: remark) { panels.show(.remark(remark)) }
    }
    ForEach(story.threads(beside: index)) { thread in
      ThreadNote(thread: thread, working: conversations.working(thread.id)) {
        panels.show(.passage(Passage(id: index, answer: thread.id)))
      }
    }
    if let kept = story.keptAnswers?[index] {
      pencil(AnswerText.plain(kept), label: "Marginalia’s answer", lines: 5)
    }
    if let remark = story.pencil?[index] { pencil(remark, label: "Marginalia", lines: 4) }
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
