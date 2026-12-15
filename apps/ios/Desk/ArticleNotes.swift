import SwiftUI

struct ArticleNotes: View {
  @Binding var story: Story
  var docked = false
  @Binding var editorOpen: Bool
  let close: () -> Void
  let jump: (Int) -> Void
  let openThread: (AnswerThread) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @State private var editing: NoteDraft?
  @State private var adding = false
  @State private var problem: String?

  private var places: [Int] {
    let rows = (story.sync?.noteRows ?? []).compactMap { note in
      note.selectedText.isEmpty ? nil : story.anchor(note.selectedText)
    }
    return Set(rows).union(story.notes.keys).union(story.markedParagraphs)
      .filter { story.paragraphs.indices.contains($0) }.sorted()
  }

  var body: some View {
    Group {
      if docked {
        VStack(spacing: 0) {
          HStack {
            Text("Notes").font(.headline).accessibilityAddTraits(.isHeader)
            Spacer()
            Button("Close notes", systemImage: "xmark", action: close).buttonStyle(RoomyIcon())
          }.padding(.leading, 20).padding(.trailing, 8).background(DeskColor.page)
          list.contentMargins(.top, 8, for: .scrollContent)
        }
      } else {
        NavigationStack {
          list.navigationTitle("Notes").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done", action: close) }
        }
      }
    }
    .escape(close, when: editing == nil)
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .sheet(item: $editing) { NoteEditor(story: $story, draft: $0) }
    .onChange(of: editing != nil) { _, open in editorOpen = open }
    .onDisappear { editorOpen = false }
  }

  private var list: some View {
    PaperList {
      if !story.unfinished.isEmpty {
        Section("Not saved yet") {
          ForEach(story.unfinished, id: \.id) { item in
            Button {
              editing = NoteDraft(
                note: item.draft.note, quote: item.draft.quote,
                annotationId: item.draft.annotationId, kept: item.id)
            } label: {
              Text(item.draft.words).font(.system(.body, design: .serif)).lineLimit(3)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityHint("Opens your words so you can save them")
          }
        }
      }
      Section("About the whole \(story.bookPart == nil ? "article" : "part")") {
        ForEach(story.articleNotes, id: \._id) { note in
          NoteRow(note: note, quoted: true) { editing = NoteDraft(note: note) }
        }
        if story.sync != nil, account.owner == story.accountID {
          Button(
            story.resuming(NoteDraft()) == nil ? "Write a note" : "Finish your note",
            systemImage: "plus"
          ) { editing = NoteDraft() }
        } else {
          wholeNote
        }
      }
      if !places.isEmpty {
        Section("Beside the text") { ForEach(places, id: \.self) { place($0) } }
      }
      if !story.keptThreads.isEmpty {
        Section("Kept answers") {
          ForEach(story.keptThreads) { thread in
            Button {
              openThread(thread)
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(thread.title).font(.body.weight(.medium)).lineLimit(2)
                Text(thread.preview).font(.system(.footnote, design: .serif)).lineLimit(3)
                  .foregroundStyle(DeskColor.pencil)
              }
              .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
              .contentShape(Rectangle())
            }.buttonStyle(.plain)
          }
        }
      }
    }
  }

  @ViewBuilder private var wholeNote: some View {
    if account.owner == nil {
      Text("Sign in to write a note about the whole article.").foregroundStyle(DeskColor.muted)
      WayOnButton("Sign in")
    } else {
      Text("Notes about the whole article need a copy in your account.")
        .foregroundStyle(DeskColor.muted)
      if story.url?.isArticle == true || story.accountID == nil {
        Button(adding ? "Adding…" : "Add this article to my account") { Task { await add() } }
          .disabled(adding)
      } else {
        Text("Until then, tap a paragraph to write beside it.").foregroundStyle(DeskColor.muted)
      }
    }
    if let problem { Problem(problem) }
  }

  private func add() async {
    guard !adding else { return }
    adding = true
    problem = nil
    defer { adding = false }
    do {
      let copy: Story
      if let url = story.url, url.isArticle {
        copy = try await account.saveLink(url)
      } else {
        let draft = ArticleDraft()
        draft.pasting = true
        draft.deviceOnly = false
        draft.title = story.title
        draft.text = story.paragraphs.joined(separator: "\n\n")
        guard await draft.save(to: account, library) else {
          problem = draft.problem ?? "Couldn’t add this article to your account. Try again."
          return
        }
        guard let saved = library.stories.first(where: { $0.accountID == account.owner && $0.title == story.title })
        else { return }
        copy = saved
      }
      close()
      visit(AccountCopy.address(copy.sync?.article ?? ""))
    } catch { problem = error.plain }
  }

  private func place(_ index: Int) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        jump(index)
      } label: {
        Text(story.paragraphs[index]).font(.system(.subheadline, design: .serif)).italic()
          .lineLimit(2).foregroundStyle(DeskColor.soft).multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityHint("Goes to this passage")
      if let note = story.notes[index] {
        Text(note).font(.callout).padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(MarkColor.pen).frame(width: 2) }
      }
      ForEach(story.accountNotes(at: index), id: \._id) { note in
        NoteRow(note: note) { editing = NoteDraft(note: note) }
      }
    }.padding(.vertical, 4)
  }
}
