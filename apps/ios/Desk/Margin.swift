import SwiftUI

struct Margin: View {
  @Binding var story: Story
  let index: Int
  var selected: NSRange?
  var reach: PassageSpan?
  let conversations: Conversations
  @Binding var question: String
  var answer: String?
  var asking: AnswerThread.Mode?
  var followUp = false
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  let listen: () -> Void
  var study: (() -> Void)?
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var still
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @FocusState private var writing: Bool
  @State private var defining: Passage?
  @State private var continuing: String?
  @FocusState private var composing: String?
  @State private var last: Int?
  @State private var failure: String?
  @State private var editing: NoteDraft?
  @State private var remark: Annotation?
  @State private var removing = false
  @State private var clearingUnderline = false
  @State private var newest: String?
  @State private var questioning = 0

  private var canAsk: Bool {
    !deviceOnly && account.canAsk(story) || OfflineModels.shared.available
  }

  private var end: Int { max(index, last ?? reach?.end ?? index) }

  private var selection: String {
    let line = story.paragraphs[index]
    guard end == index else {
      let from = selected?.location ?? 0
      let to = last == nil ? reach?.to : nil
      return story.words(
        in: PassageSpan(
          index, NSRange(location: from, length: 0), through: end,
          NSRange(location: 0, length: to ?? story.paragraphs[end].utf16.count)))
    }
    if let selected, let part = Range(selected, in: line) { return String(line[part]) }
    return line
  }

  var body: some View {
    NavigationStack {
      ScrollViewReader { view in
        PaperForm {
          passage
          cards { $0 == answer }
          notes
          remarks
          if let study {
            Section {
              Button("Study the words of this verse", action: study)
            }
          }
          if canAsk {
            Section("Ask Marginalia") {
              AskField(prompt: "Ask about this passage", text: $question, calls: questioning) {
                ask(.ask, $0)
              }
              if let failure { Problem(failure) }
            }
          } else {
            Section {
              Problem(account.silence(deviceOnly: deviceOnly))
            }
          }
          cards { $0 != answer }
          older
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
          geometry.containerSize.height - geometry.contentInsets.bottom
        } action: { previous, height in
          guard height < previous, let composing else { return }
          view.scrollTo(ThreadCard.compose(composing), anchor: .bottom)
        }
        .task(id: continuing) {
          guard let continuing else { return }
          view.scrollTo(ThreadCard.compose(continuing), anchor: .bottom)
          guard (try? await Task.sleep(for: .milliseconds(350))) != nil else { return }
          composing = continuing
          self.continuing = nil
        }
        .onChange(of: newest) { _, id in
          guard let id else { return }
          withAnimation(still ? nil : .snappy) {
            view.scrollTo(ThreadCard.place(id), anchor: .center)
          }
        }
        .task {
          if let asking, newest == nil, canAsk { ask(asking) }
          guard answer != nil, (try? await Task.sleep(for: .milliseconds(350))) != nil else {
            return
          }
          if followUp { continuing = answer } else { newest = answer }
        }
      }
      .navigationTitle("In the margin").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
      .scrollDismissesKeyboard(.interactively)
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .keys(
      keys, when: defining == nil && editing == nil && remark == nil && !removing && !clearingUnderline)
    .sheet(item: $defining) { word in
      PassageDefinition(
        story: story, paragraph: word.id,
        selection: word.selected == nil ? "" : word.selection(in: story) ?? "",
        offset: word.selected?.location,
        followUp: { thread in
          defining = nil
          continuing = thread.id
        }, settled: { story.put($0) }
      )
    }
    .sheet(item: $editing) { NoteEditor(story: $story, draft: $0) }
    .sheet(item: $remark) {
      RemarkSheet(story: $story, remark: $0, jump: leave, visit: leave)
    }
    .modifier(Autosave(value: story.notes))
  }

  private var keys: [KeyAction] {
    let asks =
      canAsk
      ? [
        KeyAction("Explain", "e") { ask(.explain) },
        KeyAction("Simplify", "s") { ask(.simplify) },
        KeyAction("Ask", "a") { questioning += 1 },
      ] : []
    let words = study.map { [KeyAction("Study the words", "t", run: $0)] } ?? []
    return asks + words + [
      KeyAction("Define", "d") { define() },
      KeyAction("Highlight", "h") { highlight(!story.marks.contains(index)) },
      KeyAction("Underline", "p") { underline() },
      KeyAction("Write a note", "n") { writing = true },
      KeyAction("Copy", "c") { UIPasteboard.general.string = selection },
      KeyAction("Close", "j", run: { dismiss() }),
      KeyAction("Close", "k", run: { dismiss() }),
    ] + KeyAction.close { dismiss() }
  }

  private func highlight(_ on: Bool) {
    for line in index...end {
      if on { story.marks.insert(line) } else { story.marks.remove(line) }
    }
    library.save()
  }

  private var underlines: [PassageInk] {
    story.strokes(index).filter { $0.kind == "underline" }
  }

  private func removeUnderlines() {
    for mark in underlines { story.ink?[mark.id] = nil }
    library.save()
  }

  private func underline() {
    let color = PassageInk.chosen("underline")
    let range = selected.flatMap { $0.length > 0 ? $0 : nil }
    if end > index {
      story.mark(
        PassageSpan(
          index, NSRange(location: range?.location ?? 0, length: 0), through: end,
          NSRange(location: 0, length: story.paragraphs[end].utf16.count)),
        kind: "underline", color: color)
    } else {
      story.mark(
        index,
        range: range ?? NSRange(location: 0, length: story.paragraphs[index].utf16.count),
        kind: "underline", color: color)
    }
    library.save()
  }

  private var listening: some View {
    Button("Listen", systemImage: "headphones", action: listen)
  }

  private var copying: some View {
    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = selection }
  }

  private var sharing: some View { ShareLink(item: selection) }

  private func define() {
    defining = Passage(id: index, selected: end == index ? selected : nil)
  }

  private func define(_ term: String, offset: Int) {
    var start = offset + (selected?.location ?? 0)
    for paragraph in index...end {
      let length = story.paragraphs[paragraph].utf16.count
      if start < length {
        let range = NSRange(location: start, length: term.utf16.count)
        defining = Passage(id: paragraph, selected: NSMaxRange(range) <= length ? range : nil)
        return
      }
      start -= length + 1
    }
    define()
  }

  @Environment(\.dynamicTypeSize) private var textSize

  private var wordActions: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 22))
    return layout {
      Button("Define") { define() }
      if canAsk {
        Button("Explain") { ask(.explain) }
        Button("Simplify") { ask(.simplify) }
      }
    }.buttonStyle(RoomyButton())
  }

  private var passage: some View {
    Section {
      DefinitionSelection(text: selection, select: define)
        .accessibilityIdentifier("margin.passage")
      wordActions
      if end + 1 < story.paragraphs.count || end > index {
        HStack {
          if end + 1 < story.paragraphs.count {
            Button("Add the next paragraph") { last = end + 1 }
          }
          Spacer()
          if last != nil { Button("Reset") { last = nil } }
        }.font(.subheadline).buttonStyle(RoomyButton())
      }
      Toggle(
        "Highlight paragraph",
        isOn: Binding(
          get: { story.marks.contains(index) },
          set: { highlight($0) }))
      Button(underlines.isEmpty ? "Underline paragraph" : "Remove underline") {
        if underlines.isEmpty { underline() } else { clearingUnderline = true }
      }
      .buttonStyle(RoomyButton())
      .question("Remove underline from this paragraph?", isPresented: $clearingUnderline) {
        Button("Remove", role: .destructive) { removeUnderlines() }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("This removes your underlines in this paragraph.")
      }
      PassageMarks(story: $story, index: index)
      ViewThatFits(in: .horizontal) {
        HStack {
          listening
          Spacer()
          copying
          Spacer()
          sharing
        }
        VStack(alignment: .leading, spacing: 4) {
          listening
          copying
          sharing
        }
      }.labelStyle(SnugLabel()).buttonStyle(RoomyButton())
    }
  }

  private func cards(_ shown: (String) -> Bool) -> some View {
    ForEach(story.threads(beside: index).reversed().filter { shown($0.id) }) { thread in
      ThreadCard(
        story: $story, id: thread.id, conversations: conversations,
        quoted: thread.selection != story.paragraphs[index], jump: leave, visit: leave,
        composing: $composing)
    }
  }

  private var notes: some View {
    Section("Your notes") {
      TextField(
        "Write a margin note",
        text: Binding(
          get: { story.notes[index] ?? "" },
          set: { story.notes[index] = $0.isEmpty ? nil : $0 }),
        prompt: .quiet("Write a margin note"), axis: .vertical
      ).lineLimit(3...10).focused($writing)
      ForEach(story.accountNotes(at: index), id: \._id) { note in
        NoteRow(note: note) { editing = NoteDraft(note: note) }
      }
      if story.sync != nil, account.owner == story.accountID {
        let draft = NoteDraft(quote: selection)
        Button(
          story.resuming(draft) == nil ? "Add another note" : "Finish your note",
          systemImage: "plus"
        ) { editing = draft }
      }
    }
  }

  @ViewBuilder private var remarks: some View {
    let found = story.remarks(at: index)
    if !found.isEmpty {
      Section("Marginalia’s notes") {
        ForEach(found) { item in
          AnnotationNote(remark: item) { remark = item }.padding(.vertical, 4)
        }
      }
    }
    if let pencil = story.pencil?[index] {
      Section("Marginalia noticed") {
        Text(pencil).font(.system(.body, design: .serif)).foregroundStyle(DeskColor.pencil)
          .textSelection(.enabled)
        if story.keptAnswers?[index]?.contains(pencil) != true {
          Button("Keep") { keep(pencil) }
        }
        ReadingSupport.report.font(.footnote)
      }
    }
  }

  @ViewBuilder private var older: some View {
    if let kept = story.keptAnswers?[index] {
      Section("Kept from Marginalia") {
        AnswerView(text: kept, lead: false, jump: { leave($0) }, visit: leave)
        ReadingSupport.report.font(.footnote)
        Button("Remove", role: .destructive) { removing = true }.foregroundStyle(DeskColor.loud)
          .question(
            "Delete this kept answer?", isPresented: $removing
          ) {
            Button("Delete", role: .destructive) {
              story.keptAnswers?[index] = nil
              library.save()
            }
            Button("Cancel", role: .cancel) {}
          } message: {
            Text("This deletes it from your notes.")
          }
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

  @discardableResult private func ask(_ mode: AnswerThread.Mode, _ asked: String? = nil) -> Bool {
    guard selection.utf16.count <= 4000 || (selected == nil && end == index) else {
      failure = "Select a shorter passage to ask about."
      return false
    }
    failure = nil
    writing = false
    let thread = AnswerThread(
      mode: mode, selection: selection, question: asked, paragraph: index,
      paragraphEnd: end > index ? end : nil)
    story.put(thread)
    conversations.begin(thread, in: story, library: library, account: account)
    newest = thread.id
    return true
  }
}
