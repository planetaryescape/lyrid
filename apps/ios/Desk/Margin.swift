import SwiftUI

struct Margin: View {
  @Binding var story: Story
  let index: Int
  var selected: NSRange?
  let conversations: Conversations
  @Binding var question: String
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  var study: (() -> Void)?
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @FocusState private var writing: Bool
  @State private var defining = false
  @State private var last: Int?
  @State private var failure: String?
  @State private var editing: NoteDraft?
  @State private var remark: Annotation?

  private var canAsk: Bool {
    !deviceOnly && account.canAnswer(story) || Insights.available
  }

  private var end: Int { max(index, last ?? index) }

  private var selection: String {
    let line = story.paragraphs[index]
    guard end == index else { return story.paragraphs[index...end].joined(separator: "\n") }
    if let selected, let part = Range(selected, in: line) { return String(line[part]) }
    return line
  }

  var body: some View {
    NavigationStack {
      PaperForm {
        passage
        notes
        remarks
        if canAsk {
          Section("Ask Marginalia") {
            HStack {
              Button("Explain") { ask(.explain) }
              Spacer()
              Button("Simplify") { ask(.simplify) }
              Spacer()
              Button("Define") { defining = true }
            }.buttonStyle(.borderless).frame(minHeight: 44)
            if let study { Button("Study the words of this verse", action: study) }
            AskField(prompt: "Ask about this passage", text: $question) { ask(.ask, $0) }
            if let failure { Problem(failure) }
          }
        } else {
          Section {
            Text(ReaderError.companion.localizedDescription).foregroundStyle(DeskColor.muted)
          }
        }
        ForEach(story.threads(at: index).reversed()) { thread in
          ThreadCard(
            story: $story, id: thread.id, conversations: conversations,
            quoted: thread.selection != story.paragraphs[index], jump: leave, visit: leave)
        }
        older
      }
      .navigationTitle("In the margin").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
      .scrollDismissesKeyboard(.interactively)
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .sheet(isPresented: $defining) {
      PassageDefinition(
        story: story, paragraph: index, selection: selected == nil || end > index ? "" : selection,
        offset: selected?.location
      ) { story.put($0) }
    }
    .sheet(item: $editing) { NoteEditor(story: $story, draft: $0) }
    .sheet(item: $remark) {
      AnnotationSheet(story: $story, remark: $0, jump: leave, visit: leave)
    }
    .modifier(Autosave(value: story.notes))
  }

  private var passage: some View {
    Section {
      Text(selection).font(.system(.body, design: .serif)).textSelection(.enabled)
      if end + 1 < story.paragraphs.count || end > index {
        HStack {
          if end + 1 < story.paragraphs.count {
            Button("Add the next paragraph") { last = end + 1 }
          }
          Spacer()
          if end > index { Button("Reset") { last = nil } }
        }.font(.subheadline).buttonStyle(.borderless).frame(minHeight: 44)
      }
      Toggle(
        "Highlight paragraph",
        isOn: Binding(
          get: { story.marks.contains(index) },
          set: { value in
            for line in index...end {
              if value { story.marks.insert(line) } else { story.marks.remove(line) }
            }
            library.save()
          }))
      PassageMarks(story: $story, index: index)
      HStack {
        Button("Listen", systemImage: "headphones") {
          player.start(story, at: index)
          dismiss()
        }
        Spacer()
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = selection }
        Spacer()
        ShareLink(item: selection)
      }.buttonStyle(.borderless)
    }
  }

  private var notes: some View {
    Section("Your notes") {
      TextField(
        "Write a margin note",
        text: Binding(
          get: { story.notes[index] ?? "" },
          set: { story.notes[index] = $0.isEmpty ? nil : $0 }), axis: .vertical
      ).lineLimit(3...10).focused($writing)
      ForEach(story.accountNotes(at: index), id: \._id) { note in
        NoteRow(note: note) { editing = NoteDraft(note: note) }
      }
      if story.sync != nil, account.owner == story.accountID {
        Button("Add another note", systemImage: "plus") {
          editing = NoteDraft(quote: selection)
        }
      }
    }
  }

  @ViewBuilder private var remarks: some View {
    let found = story.remarks(at: index)
    if !found.isEmpty {
      Section("Marginalia’s notes") {
        ForEach(found) { item in AnnotationNote(remark: item) { remark = item }.padding(.vertical, 4) }
      }
    }
    if let pencil = story.pencil?[index] {
      Section("Marginalia noticed") {
        Text(pencil).font(.system(.body, design: .serif)).foregroundStyle(DeskColor.pencil)
          .textSelection(.enabled)
        if story.keptAnswers?[index]?.contains(pencil) != true {
          Button("Keep") { keep(pencil) }
        }
      }
    }
  }

  @ViewBuilder private var older: some View {
    if let kept = story.keptAnswers?[index] {
      Section("Kept from Marginalia") {
        AnswerView(text: kept, lead: false, jump: { leave($0) }, visit: leave)
        Button("Remove", role: .destructive) {
          story.keptAnswers?[index] = nil
          library.save()
        }.tint(DeskColor.loud)
      }
    }
  }

  private func leave(_ paragraph: Int) {
    dismiss()
    jump(paragraph)
  }

  private func leave(_ url: URL) {
    dismiss()
    visit(url)
  }

  private func keep(_ text: String) {
    var kept = story.keptAnswers ?? [:]
    kept[index] = [kept[index], text].compactMap { $0 }.joined(separator: "\n\n")
    story.keptAnswers = kept
    library.save()
  }

  private func ask(_ mode: AnswerThread.Mode, _ asked: String? = nil) {
    guard selection.utf16.count <= 4000 || (selected == nil && end == index) else {
      failure = "Select a shorter passage to ask about."
      return
    }
    failure = nil
    let thread = AnswerThread(
      mode: mode, selection: selection, question: asked, paragraph: index,
      paragraphEnd: end > index ? end : nil)
    story.put(thread)
    conversations.begin(thread, in: story, library: library, account: account)
  }
}
