import SwiftUI

struct ArticleNotes: View {
  @Binding var story: Story
  let jump: (Int) -> Void
  let openThread: (AnswerThread) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var editing: NoteDraft?

  private var places: [Int] {
    let rows = (story.sync?.noteRows ?? []).compactMap { note in
      note.selectedText.isEmpty ? nil : story.anchor(note.selectedText)
    }
    return Set(rows).union(story.notes.keys).union(story.markedParagraphs)
      .filter { story.paragraphs.indices.contains($0) }.sorted()
  }

  var body: some View {
    NavigationStack {
      PaperList {
        Section("About the whole \(story.bookPart == nil ? "article" : "part")") {
          ForEach(story.articleNotes, id: \._id) { note in
            NoteRow(note: note, quoted: true) { editing = NoteDraft(note: note) }
          }
          if story.sync != nil, account.owner == story.accountID {
            Button("Write a note", systemImage: "plus") { editing = NoteDraft() }
          } else {
            Text("Sign in to add a note about the whole article.").foregroundStyle(DeskColor.muted)
          }
        }
        if !places.isEmpty {
          Section("Beside the text") { ForEach(places, id: \.self) { place($0) } }
        }
        if !story.keptThreads.isEmpty {
          Section("Kept answers") {
            ForEach(story.keptThreads) { thread in
              Button {
                dismiss()
                openThread(thread)
              } label: {
                VStack(alignment: .leading, spacing: 4) {
                  Text(thread.title).font(.body.weight(.medium)).lineLimit(2)
                  Text(thread.preview).font(.system(.footnote, design: .serif)).lineLimit(3)
                    .foregroundStyle(DeskColor.pencil)
                }
              }.buttonStyle(.plain)
            }
          }
        }
      }
      .navigationTitle("Notes").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .sheet(item: $editing) { NoteEditor(story: $story, draft: $0) }
  }

  private func place(_ index: Int) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        dismiss()
        jump(index)
      } label: {
        Text(story.paragraphs[index]).font(.system(.subheadline, design: .serif)).italic()
          .lineLimit(2).foregroundStyle(DeskColor.soft).multilineTextAlignment(.leading)
      }.buttonStyle(.plain).accessibilityHint("Goes to this passage")
      if let note = story.notes[index] {
        Text(note).font(.callout).padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(DeskColor.ink).frame(width: 2) }
      }
      ForEach(story.accountNotes(at: index), id: \._id) { note in
        NoteRow(note: note) { editing = NoteDraft(note: note) }
      }
    }.padding(.vertical, 4)
  }
}
