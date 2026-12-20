import SwiftUI

struct StudyFollowUps: View {
  let sources: [StudySourceName]
  let open: (StudySourceName) -> Void
  let answered: () async -> Void
  @State private var questions: StudyQuestions
  @Environment(AccountReader.self) private var account
  @Environment(\.scenePhase) private var phase

  init(
    run: String, sources: [StudySourceName], open: @escaping (StudySourceName) -> Void,
    answered: @escaping () async -> Void
  ) {
    self.sources = sources
    self.open = open
    self.answered = answered
    _questions = State(initialValue: StudyQuestions(run: run))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Divider().overlay(DeskColor.rule)
      Text("Ask a follow-up").font(.system(.title3, design: .serif))
        .accessibilityAddTraits(.isHeader)
      ForEach(questions.rows ?? []) { row($0) }
      if questions.rows == nil {
        if questions.failed {
          Problem("Your questions could not load. Try again.")
          Button("Try again") { Task { await questions.load(account) } }.buttonStyle(DeskButton())
        } else {
          ProgressView("Loading your questions…")
        }
      }
      if questions.running != nil {
        Button("Stop answer") { Task { await questions.stop(account) } }
          .buttonStyle(DeskButton()).disabled(questions.busy)
      }
      if questions.full {
        Text("This study has reached its limit for follow-up questions.").font(.subheadline)
          .foregroundStyle(DeskColor.muted)
      } else {
        form
      }
      if let problem = questions.problem { Problem(problem) }
    }
    .task { await questions.load(account) }
    .task(id: questions.running != nil && phase == .active) {
      if phase == .active { await questions.watch(account) }
    }
    .onChange(of: questions.answered) { Task { await answered() } }
  }

  private var form: some View {
    VStack(alignment: .leading, spacing: 12) {
      PaperField("Your question") {
        TextField(
          "What would you like to understand better?",
          text: Binding(
            get: { questions.draft },
            set: { questions.draft = $0.clipped(to: StudyQuestions.characterLimit) }),
          prompt: .quiet("What would you like to understand better?"), axis: .vertical
        ).lineLimit(3...8).padding(.vertical, 12)
      }.disabled(questions.busy)
      Button(questions.busy ? "Sending…" : "Ask about this study") {
        Task { await questions.ask(account) }
      }.buttonStyle(DeskButton()).disabled(!questions.canAsk)
      if questions.running != nil {
        Text("Wait for the current answer to finish or stop it first.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
      }
    }
  }

  private func row(_ item: StudyQuestion) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(item.question).font(.subheadline.weight(.medium))
      if let answer = item.answer {
        if answer.evidenceCoverage == "outside_saved_sources" {
          Text("The sources of this study do not cover this question.").font(.footnote)
            .foregroundStyle(DeskColor.muted)
        }
        if (try? AnswerSafety.checkReply(answer.answer)) != nil {
          CitedParagraph(
            text: CitedText(text: answer.answer, evidenceIds: answer.evidenceIds), sources: sources,
            open: open)
        } else {
          Problem(AnswerSafety.message)
        }
        ReadingSupport.report.font(.footnote)
      } else {
        Text(item.note).font(.subheadline).foregroundStyle(DeskColor.muted)
      }
      if item.retryable, !questions.full {
        Button("Ask again") { questions.askAgain(item) }.buttonStyle(DeskLink())
          .disabled(questions.busy || questions.running != nil)
      }
    }
  }
}
