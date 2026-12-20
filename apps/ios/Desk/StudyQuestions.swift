import Foundation
import Observation

struct StudyQuestion: Decodable, Equatable, Identifiable {
  struct Answer: Decodable, Equatable {
    let answer: String
    let evidenceCoverage: String
    let evidenceIds: [String]
  }
  let id: String
  let requestKey: String
  let question: String
  let status: String
  let answer: Answer?

  var running: Bool { status == "queued" || status == "running" }
  var accepted: Bool { running || status == "complete" }
  var retryable: Bool { status == "failed" || status == "cancelled" }
  var note: String {
    if running { return "Preparing an answer…" }
    return status == "cancelled"
      ? "Answer stopped." : "This answer could not finish. You can ask the question again."
  }
}

@MainActor @Observable final class StudyQuestions {
  private struct Sent: Equatable {
    let question: String
    let key: String
  }

  let run: String
  private(set) var rows: [StudyQuestion]?
  private(set) var failed = false
  private(set) var busy = false
  private(set) var problem: String?
  var draft: String { didSet { Self.drafts[run] = draft.isEmpty ? nil : draft } }
  static let answerLimit = 12
  static let attemptLimit = 24
  static let characterLimit = 2000
  private static var drafts = [String: String]()
  private static var waiting = [String: Sent]()

  init(run: String) {
    self.run = run
    draft = Self.drafts[run] ?? ""
  }

  var running: StudyQuestion? { rows?.first(where: \.running) }
  var answered: Int { rows?.count { $0.status == "complete" } ?? 0 }
  var full: Bool { answered >= Self.answerLimit || (rows?.count ?? 0) >= Self.attemptLimit }
  var canAsk: Bool {
    rows != nil && !busy && running == nil && !full && !draft.trimmed.isEmpty
  }

  func load(_ account: AccountReader) async {
    failed = false
    do {
      let found: [StudyQuestion] = try await account.query(
        "scriptureStudyFollowUps:list", ["runId": run])
      rows = found
      settle(found)
    } catch { if !Task.isCancelled { failed = true } }
  }

  func watch(_ account: AccountReader, every pulse: Duration = StudySession.pulse) async {
    while running != nil {
      guard (try? await Task.sleep(for: pulse)) != nil else { return }
      await load(account)
    }
  }

  func ask(_ account: AccountReader) async {
    guard canAsk else { return }
    let question = draft.trimmed.clipped(to: Self.characterLimit).trimmed
    do {
      try AnswerSafety.checkQuestion(question)
    } catch {
      problem = error.plain
      return
    }
    busy = true
    problem = nil
    defer { busy = false }
    if Self.waiting[run]?.question != question {
      Self.waiting[run] = Sent(question: question, key: UUID().uuidString.lowercased())
    }
    guard let sent = Self.waiting[run] else { return }
    do {
      try await account.send(
        "scriptureStudyFollowUps:ask",
        ["runId": run, "question": sent.question, "requestKey": sent.key])
      if Self.waiting[run] == sent { Self.waiting[run] = nil }
      draft = ""
      await load(account)
    } catch {
      let reason = (error as? Refusal)?.reason
      await load(account)
      guard Self.waiting[run] == sent else { return }
      problem = reason ?? "The question was not sent. Your words are still here. Try again."
    }
  }

  func stop(_ account: AccountReader) async {
    guard let running, !busy else { return }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await account.send("scriptureStudyFollowUps:cancel", ["id": running.id])
      await load(account)
    } catch {
      problem =
        (error as? Refusal)?.reason ?? "The answer may still be running. Choose Stop answer again."
    }
  }

  func askAgain(_ row: StudyQuestion) {
    Self.waiting[run] = nil
    problem = nil
    draft = row.question
  }

  private func settle(_ rows: [StudyQuestion]) {
    guard let sent = Self.waiting[run], let row = rows.first(where: { $0.requestKey == sent.key })
    else { return }
    Self.waiting[run] = nil
    problem = nil
    if row.accepted, draft.trimmed == row.question { draft = "" }
  }
}
