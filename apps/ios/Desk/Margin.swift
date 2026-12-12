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
  @State private var job: Task<Void, Never>?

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
        if index != nil || account.owner != nil && story.sync != nil {
          Section {
            TextField(
              index == nil ? "Ask about this article" : "Ask about this passage",
              text: $draft.question, axis: .vertical
            ).focused($input, equals: .question)
          }
        }
        if story.sync != nil && story.accountID == account.owner && account.owner != nil {
          Section {
            Toggle("Deep study", isOn: $deep)
            if draft.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              && index != nil
            {
              Button("Explain") { respond("explain") }
              Button("Simplify") { respond("simplify") }
            } else {
              Button("Ask") { respond(index == nil ? "article" : "ask") }.disabled(
                draft.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
          } header: {
            Text("Account companion")
          } footer: {
            Text(
              "Uses your account provider and sends the text and your question. Provider charges may apply."
            )
          }.disabled(working)
        }
        Section("On this device") {
          if Insights.available {
            Button(
              index == nil
                ? "Summarize article" : draft.question.isEmpty ? "Explain passage" : "Ask"
            ) { generate() }
            .disabled(working)

          } else {
            Text(
              "For summaries and explanations, turn on Apple Intelligence on a supported device and wait for the model to download."
            )
          }
        }
        Section {
          if working {
            ProgressView("Reading…")
            Button("Cancel") { job?.cancel() }
          }
          if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
          let result = index == nil && draft.answer.isEmpty ? story.summary : draft.answer
          if !result.isEmpty {
            Text(result).textSelection(.enabled)
            if index != nil {
              Button("Keep") {
                keep([draft.asked, result].filter { !$0.isEmpty }.joined(separator: "\n"))
                draft = Draft()
              }
            }
          }
        }
      }
      .navigationTitle(index == nil ? "Summary" : "In the margin")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
    }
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
    guard let sync = story.sync, account.owner == story.accountID else { return }
    let question = draft.question.trimmingCharacters(in: .whitespacesAndNewlines)
    var args = sync.scope
    args["mode"] = mode
    guard selected == nil || selection.utf16.count <= 4000 else {
      failure = "Select a shorter passage to ask about."
      return
    }
    args["title"] = DefinitionContext.window(story.title, around: 0, limit: 500).0
    args["selection"] = DefinitionContext.window(selection, around: 0, limit: 4000).0
    args["paragraphIndex"] = index.map { $0 as Any } ?? NSNull()
    args["paragraphs"] = story.paragraphs
    args["question"] = question
    args["history"] = Array(draft.history.suffix(12))
    args["depth"] = deep ? "deep" : "quick"
    args["web"] = false
    working = true
    failure = ""
    job = Task {
      defer { working = false }
      do {
        let reply: String = try await account.invoke("action", "companion:respond", args)
        try Task.checkCancellation()
        draft.asked = question.isEmpty ? mode.capitalized : question
        draft.answer = reply
        draft.history.append(["role": "user", "content": draft.asked])
        draft.history.append(["role": "assistant", "content": reply])
        if draft.question == question { draft.question = "" }
      } catch {
        if !Task.isCancelled {
          failure =
            "Couldn’t get an account answer. Check the connection, text length and provider settings."
        }
      }
    }
  }

  func generate() {
    working = true
    failure = ""
    job = Task {
      defer { working = false }
      do {
        if let index {
          let asked = draft.question
          var lines = story.paragraphs
          if selected != nil { lines[index] = selection }
          let answer = try await Insights.answer(
            asked.isEmpty ? "Explain the selected passage in plain language." : asked,
            text: Insights.passage(lines, at: index))
          draft.asked = asked
          draft.answer = answer
        } else {
          draft.answer = ""
          story.summary = try await Insights.summarize(story.paragraphs)
          library.save()
        }
      } catch is CancellationError {
      } catch { failure = error.localizedDescription }
    }
  }
}
