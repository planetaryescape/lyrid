import SwiftUI

@MainActor @Observable final class PausedMargin {
  enum State: Equatable {
    case none, bibleOff, paused, noProvider, unfinished, preparing, ready

    var reason: String? {
      switch self {
      case .none: nil
      case .bibleOff:
        "Margin notes are paused because Bible reading is off. Turn it on in Settings to resume."
      case .paused:
        "Margin notes are paused because Bible reading was off when you opened this passage."
      case .noProvider:
        "Margin notes are paused because no reading service is connected. Connect one in Settings."
      case .unfinished: "Margin notes stopped before the closing question was ready."
      case .preparing: "Preparing margin notes. You can keep reading."
      case .ready: "Margin notes are ready."
      }
    }
    var canResume: Bool { self == .paused || self == .unfinished }
  }

  private struct Closing: Decodable { let _id: String }

  private(set) var state = State.none
  private(set) var busy = false
  private(set) var problem: String?
  nonisolated static let pulse = Duration.seconds(15)

  func load(_ story: Story, _ account: AccountReader) async {
    guard account.holds(story), let article = story.sync?.article else {
      state = .none
      return
    }
    guard let found = try? await find(article, account), !Task.isCancelled else { return }
    state = found == .none && (state == .preparing || state == .ready) ? .ready : found
  }

  func watch(_ story: Story, _ account: AccountReader, every pulse: Duration = PausedMargin.pulse)
    async
  {
    while state == .preparing {
      guard (try? await Task.sleep(for: pulse)) != nil else { return }
      await load(story, account)
    }
  }

  func resume(_ story: Story, _ account: AccountReader) async {
    guard !busy, state.canResume, let article = story.sync?.article else { return }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await account.send("bible:resumeAnnotations", ["articleId": article])
      state = .preparing
    } catch {
      problem =
        (error as? Refusal)?.reason
        ?? "Margin notes did not resume. Check your connection and try again."
    }
  }

  func show(_ story: Story, _ account: AccountReader) async {
    guard !busy, state == .ready else { return }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await account.reconcile(story.id, refresh: true)
      state = .none
    } catch { problem = error.plain }
  }

  private func find(_ article: String, _ account: AccountReader) async throws -> State {
    guard let source = try await account.studySource(article).article else { return .none }
    switch (source.annotationStatus, source.skipReason) {
    case ("pending", _): return .preparing
    case ("skipped", "no_provider"): return .noProvider
    case ("skipped", "bible_disabled"):
      let preferences: ScripturePreferences = try await account.query("bible:preferences")
      return preferences.enabled ? .paused : .bibleOff
    case ("annotated", _):
      let closing: Closing? = try await account.query(
        "reflections:getByArticle", ["articleId": article])
      return closing == nil ? .unfinished : .none
    default: return .none
    }
  }
}

struct PausedNotes: View {
  let story: Story
  @Environment(AccountReader.self) private var account
  @Environment(\.scenePhase) private var phase
  @State private var margin = PausedMargin()

  init(story: Story) { self.story = story }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let reason = margin.state.reason {
        Text(reason).font(.footnote).foregroundStyle(DeskColor.muted)
          .fixedSize(horizontal: false, vertical: true)
        WayOnButton(reason)
        if margin.state.canResume {
          Button(margin.busy ? "Resuming…" : "Resume margin notes") {
            Task { await margin.resume(story, account) }
          }.buttonStyle(DeskLink()).disabled(margin.busy)
        }
        if margin.state == .ready {
          Button("Show them") { Task { await margin.show(story, account) } }
            .buttonStyle(DeskLink()).disabled(margin.busy)
        }
        if let problem = margin.problem { Problem(problem) }
      }
    }
    .task(id: account.owner) { await margin.load(story, account) }
    .task(id: margin.state == .preparing && phase == .active) {
      if phase == .active { await margin.watch(story, account) }
    }
  }
}
