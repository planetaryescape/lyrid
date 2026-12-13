import SwiftUI

struct Margin: View {
  @Binding var story: Story
  let index: Int?
  var selected: NSRange?
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @FocusState private var input: Input?
  enum Input { case note, question }
  @State private var defining = false
  @State private var deep = false
  @Binding var draft: Draft
  @Environment(Library.self) var library
  @Environment(\.dismiss) var dismiss
  @State private var working = false
  @State private var failure = ""
  @State private var onDevice = false
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @State private var job: Task<Void, Never>?

  private var question: String {
    draft.question.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var cloud: Bool { !deviceOnly && account.canAnswer(story) }
  private var canAsk: Bool { cloud || Insights.available }

  private var selection: String {
    guard let index else { return "" }
    let line = story.paragraphs[index]
    if let selected, let part = Range(selected, in: line) { return String(line[part]) }
    return line
  }

  var body: some View {
    NavigationStack {
      Form {
        if let index {
          Section {
            Text(selection).font(.system(.body, design: .serif)).textSelection(
              .enabled)
            Toggle(
              "Highlight paragraph",
              isOn: Binding(
                get: { story.marks.contains(index) },
                set: { value in
                  if value { story.marks.insert(index) } else { story.marks.remove(index) }
                  library.save()
                }))
            HStack {
              Button("Define", systemImage: "character.book.closed") { defining = true }
              Spacer()
              Button("Listen", systemImage: "headphones") {
                player.start(story, at: index)
                dismiss()
              }
              Spacer()
              ShareLink(item: selection)
            }.buttonStyle(.borderless)
            PassageMarks(story: $story, index: index)
            TextField(
              "Write a margin note",
              text: Binding(
                get: { story.notes[index] ?? "" },
                set: {
                  story.notes[index] = $0.isEmpty ? nil : $0
                }), axis: .vertical
            ).lineLimit(3...10).focused($input, equals: .note)
          }
          if let notes = story.sync?.otherNotes[index] {
            Section("Your account notes") {
              Text(notes.joined(separator: "\n\n")).textSelection(.enabled)
            }
          }
          if let answers = story.sync?.otherAnswers[index] {
            Section("Kept from Marginalia") {
              Text(answers.joined(separator: "\n\n")).textSelection(.enabled)
            }
          }
          if let remark = story.pencil?[index] {
            Section("Marginalia noticed") {
              Text(remark).foregroundStyle(.secondary).textSelection(.enabled)
              if story.keptAnswers?[index]?.contains(remark) != true {
                Button("Keep") { keep(remark) }
              }
            }
          }
          if let kept = story.keptAnswers?[index] {
            Section("Kept from Marginalia") {
              Text(kept).foregroundStyle(.secondary).textSelection(.enabled)
              Button("Remove", role: .destructive) {
                story.keptAnswers?[index] = nil
                library.save()
              }
            }
          }
        }
        if canAsk {
          Section {
            TextField(
              index == nil ? "Ask about this article" : "Ask about this passage",
              text: $draft.question, axis: .vertical
            ).focused($input, equals: .question)
            if cloud { Toggle("Deep study", isOn: $deep) }
            if !question.isEmpty {
              Button("Ask") { respond(index == nil ? "article" : "ask") }
            } else if index == nil {
              Button("Summarize") { respond("summary") }
            } else {
              Button("Explain") { respond("explain") }
              Button("Simplify") { respond("simplify") }
            }
          }.disabled(working)
        } else {
          Section { Text(ReaderError.companion.localizedDescription).foregroundStyle(.secondary) }
        }
        Section {
          if working {
            ProgressView("Reading…")
            Button("Cancel") { job?.cancel() }
          }
          if !failure.isEmpty { Text(failure).foregroundStyle(DeskColor.pencil) }
          let result = index == nil && draft.answer.isEmpty ? story.summary : draft.answer
          if !result.isEmpty {
            Text(
              (try? AttributedString(
                markdown: result,
                options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                ?? AttributedString(result)
            )
            .font(.system(.body, design: .serif)).lineSpacing(6).textSelection(.enabled)
            if onDevice {
              Text("Answered on this device").font(.caption).foregroundStyle(DeskColor.muted)
            }
            if index != nil {
              Button("Keep") {
                keep([draft.asked, result].filter { !$0.isEmpty }.joined(separator: "\n"))
                draft = Draft()
              }
            }
          }
        }
      }
      .scrollContentBackground(.hidden).background(DeskColor.page.ignoresSafeArea())
      .navigationTitle(index == nil ? "Summary" : "In the margin")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .onAppear {
      if index != nil { input = selected == nil ? .note : .question }
    }
    .sheet(isPresented: $defining) {
      if let index {
        PassageDefinition(
          story: story, paragraph: index, selection: selected == nil ? "" : selection,
          offset: selected?.location,
          answered: { word, answer in
            draft.asked = word
            draft.answer = answer
          },
          keep: {
            keep($0)
            draft = Draft()
          })
      }
    }
    .modifier(Autosave(value: story.notes))
    .onDisappear { job?.cancel() }
  }

  func keep(_ text: String) {
    guard let index else { return }
    var kept = story.keptAnswers ?? [:]
    kept[index] = [kept[index], text].compactMap { $0 }.joined(separator: "\n\n")
    story.keptAnswers = kept
    library.save()
  }

  func respond(_ mode: String) {
    guard selected == nil || selection.utf16.count <= 4000 else {
      failure = "Select a shorter passage to ask about."
      return
    }
    let asked = question
    let label = asked.isEmpty ? mode.capitalized : asked
    let request = cloud ? cloudRequest(mode, asked) : nil
    let story = story
    let local = localQuestion(mode, asked)
    let index = index
    var lines = story.paragraphs
    if let index, selected != nil { lines[index] = selection }
    let passages = lines
    working = true
    failure = ""
    job = Task {
      defer { working = false }
      do {
        let reply = try await Companion.answer(
          cloud: request.map { args in { try await account.companion(args) } },
          device: Insights.available
            ? {
              if let index {
                try await Insights.answer(local, text: Insights.passage(passages, at: index))
              } else if mode == "summary" {
                try await Insights.summarize(passages)
              } else {
                try await Insights.answer(local, about: passages)
              }
            } : nil)
        try Task.checkCancellation()
        onDevice = reply.onDevice
        if mode == "summary" {
          draft.answer = ""
          self.story.summary = reply.text
          library.save()
          return
        }
        draft.asked = label
        draft.answer = reply.text
        draft.history.append(["role": "user", "content": label])
        draft.history.append(["role": "assistant", "content": reply.text])
        if question == asked { draft.question = "" }
      } catch {
        guard !Task.isCancelled else { return }
        failure =
          error is ReaderError
          ? error.localizedDescription : ReaderError.unanswered.localizedDescription
      }
    }
  }

  private func cloudRequest(_ mode: String, _ asked: String) -> [String: Any] {
    var args = story.sync?.scope ?? [:]
    args["mode"] = mode == "summary" ? "article" : mode
    args["title"] = DefinitionContext.window(story.title, around: 0, limit: 500).0
    args["selection"] = DefinitionContext.window(selection, around: 0, limit: 4000).0
    args["paragraphIndex"] = index.map { $0 as Any } ?? NSNull()
    args["paragraphs"] = story.paragraphs
    args["question"] = mode == "summary" ? Insights.summaryQuestion : asked.clipped(to: 2000)
    args["history"] = mode == "summary" ? [] : Array(draft.history.suffix(12))
    args["depth"] = deep ? "deep" : "quick"
    args["web"] = false
    return args
  }

  private func localQuestion(_ mode: String, _ asked: String) -> String {
    switch mode {
    case "explain": "Explain the selected passage in plain language."
    case "simplify": "Rewrite the selected passage in simpler words."
    default: asked
    }
  }
}
