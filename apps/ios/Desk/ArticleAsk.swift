import SwiftUI

struct ArticleAsk: View {
  @Binding var story: Story
  let conversations: Conversations
  @Binding var question: String
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @State private var summarising = false
  @State private var problem: String?

  private var noun: String { story.sync?.unit == nil ? "article" : "book" }
  private var canAsk: Bool {
    !deviceOnly && account.canAsk(story) || OfflineModels.shared.available
  }

  var body: some View {
    NavigationStack {
      PaperForm {
        if canAsk {
          Section {
            AskField(prompt: "Ask about the whole \(noun)", text: $question) { asked in
              let thread = AnswerThread(mode: .article, question: asked)
              story.put(thread)
              conversations.begin(thread, in: story, library: library, account: account)
              return true
            }
          }
        } else {
          Problem(account.silence(deviceOnly: deviceOnly))
        }
        if story.sync == nil || account.plan.inUse || deviceOnly { summary }
        ForEach(story.conversations.reversed()) { thread in
          ThreadCard(
            story: $story, id: thread.id, conversations: conversations, quoted: true,
            jump: { paragraph in
              dismiss()
              jump(paragraph)
            },
            visit: { url in
              dismiss()
              visit(url)
            })
        }
      }
      .navigationTitle("Ask the \(noun)").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
      .scrollDismissesKeyboard(.interactively)
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
  }

  private var summary: some View {
    Section("Summary") {
      if summarising {
        ProgressView("Reading")
      } else {
        if !story.summary.isEmpty {
          AnswerView(text: story.summary, lead: false, jump: { _ in }, visit: { _ in })
          ReadingSupport.report.font(.footnote)
        }
        if canAsk { Button(story.summary.isEmpty ? "Summarise" : "Redo", action: summarise) }
      }
      if let problem { Problem(problem) }
    }
  }

  private func summarise() {
    summarising = true
    problem = nil
    let story = story
    let owner = account.owner
    Task {
      defer { summarising = false }
      do {
        let request = AnswerThread(mode: .article, question: Insights.summaryQuestion)
          .request(story, history: [], options: AnswerOptions())
        let reply = try await Companion.answer(
          deviceOnly: deviceOnly,
          cloud: account.canAsk(story)
            ? {
              if account.canUsePlan(story) {
                let text = Insights.excerpts(story.paragraphs, question: Insights.summaryQuestion)
                return try await account.plan.answer(
                  instructions: Insights.instructions,
                  input: Insights.summaryQuestion + "\n\n" + text)
              }
              return try await account.companion(request)
            } : nil,
          device: OfflineModels.shared.available
            ? { try await Insights.summarize(story.paragraphs) } : nil)
        guard owner == account.owner, story.id == self.story.id, !Task.isCancelled else { return }
        self.story.summary = reply.text
        library.save()
      } catch { problem = error.plain }
    }
  }
}

struct SummaryWord: View {
  let argument: Argument
  let choose: (String) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          Text("Select a word or short phrase, then choose Define.").font(.subheadline)
            .foregroundStyle(DeskColor.pencil)
          DefinitionSelection(text: argument.words) { word, _ in
            let term = word.trimmed
            guard !term.isEmpty, term.utf16.count <= 200 else { return }
            dismiss()
            choose(term)
          }
        }.padding(24).frame(maxWidth: 660).frame(maxWidth: .infinity)
      }
      .background(DeskColor.page.ignoresSafeArea())
      .navigationTitle("Which word?").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
    }.tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
  }
}

struct SummaryMeaning: View {
  @Binding var story: Story
  let word: String
  let conversations: Conversations
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @State private var id: String?

  var body: some View {
    NavigationStack {
      PaperForm {
        if let id {
          ThreadCard(
            story: $story, id: id, conversations: conversations, quoted: true, jump: { _ in },
            visit: { url in
              dismiss()
              visit(url)
            })
        }
      }
      .navigationTitle(word).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .onAppear {
      guard id == nil else { return }
      let thread = AnswerThread(mode: .define, selection: word, inSummary: true)
      id = thread.id
      story.put(thread)
      conversations.begin(thread, in: story, library: library, account: account)
    }
  }
}
