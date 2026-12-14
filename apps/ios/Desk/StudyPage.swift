import SwiftUI

struct StudyPage: View {
  @State private var session: StudySession
  let title: String
  let desk: StudyDesk
  let anchor: (String) -> Void
  let again: (StudySelection) async -> Void
  let removed: () -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.scenePhase) private var phase
  @State private var deleting = false
  @State private var evidence: StudyCitation?

  init(
    session: StudySession, title: String, desk: StudyDesk, anchor: @escaping (String) -> Void,
    again: @escaping (StudySelection) async -> Void, removed: @escaping () -> Void
  ) {
    _session = State(initialValue: session)
    self.title = title
    self.desk = desk
    self.anchor = anchor
    self.again = again
    self.removed = removed
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 26) {
        if session.study != nil {
          progress
          if let run = session.published { result(run) }
          controls
        } else if session.failed {
          Problem("This saved study could not load. Check your connection and try again.")
          Button("Try again") { Task { await session.load(account) } }.buttonStyle(DeskButton())
        } else {
          ProgressView("Opening the study…")
        }
      }
      .frame(maxWidth: 620, alignment: .leading).padding(24)
      .frame(maxWidth: .infinity)
    }.scrollEdgeEffectStyle(.hard, for: .top)
      .background(DeskColor.page.ignoresSafeArea())
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
      .sheet(item: $evidence) { StudySourceSheet(citation: $0) }
      .task { await session.load(account) }
      .task(id: session.running && phase == .active) {
        if phase == .active { await session.watch(account) }
      }
      .task(id: session.published?.runId) { await session.loadResult(account) }
      .alert(
        "Delete this study?", isPresented: $deleting
      ) {
        Button("Delete", role: .destructive) {
          Task {
            await session.remove(account)
            if session.removed { removed() }
          }
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("Your notes and marks stay.")
      }
  }

  @ViewBuilder private var progress: some View {
    if session.running {
      VStack(alignment: .leading, spacing: 10) {
        ProgressView(
          session.study?.activeRun?.status == "queued"
            ? "The study is waiting to start." : "Preparing your study.")
        Text("You can close this page and keep reading. The study finishes on its own.")
        if session.published != nil {
          Text("Your previous result stays below until a new one is ready.")
        }
        Button("Stop study") { Task { await session.stop(account) } }
          .buttonStyle(DeskButton()).disabled(session.busy)
      }.font(.subheadline)
      if session.lost {
        Problem("Couldn’t check on this study. Check your connection. Trying again…")
      }
    } else if let ending = session.study?.activeRun?.ending(hasResult: session.published != nil) {
      Problem(ending)
    }
  }

  @ViewBuilder private func result(_ run: StudyRun) -> some View {
    if let omission = run.omission { Problem(omission) }
    if let findings = session.findings {
      StudyResult(
        run: run, findings: findings, sources: session.sources(), anchor: anchor,
        open: { evidence = StudyCitation(run: run.runId, source: $0) })
      StudyFollowUps(
        run: run.runId, sources: session.sources(),
        open: { evidence = StudyCitation(run: run.runId, source: $0) },
        answered: { await session.loadExtraSources(account) }
      ).id(run.runId)
      StudySourceList(
        run: run, sources: session.sources(),
        open: { evidence = StudyCitation(run: run.runId, source: $0) })
      StudyCoverage(run: run)
    } else if session.resultFailed {
      Problem("The findings could not load. Check your connection and try again.")
      Button("Try again") {
        Task {
          await session.load(account)
          await session.loadResult(account)
        }
      }.buttonStyle(DeskButton())
    } else {
      ProgressView("Loading the findings…")
    }
  }

  private var controls: some View {
    VStack(alignment: .leading, spacing: 12) {
      Divider().overlay(DeskColor.rule)
      if !session.running, let study = session.study {
        if session.outdated(desk.source) {
          Problem(
            "The saved text of this passage changed after this study. The study is out of date.")
          fresh(study.selection)
        } else {
          Button(
            session.busy
              ? "Starting…" : session.published == nil ? "Retry study" : "Refresh study"
          ) { Task { await session.refresh(account) } }
          .buttonStyle(DeskButton()).disabled(session.busy)
          if session.refused { fresh(study.selection) }
        }
        Text("A new run uses your AI provider and can cost money.").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
      if let problem = session.problem ?? desk.problem { Problem(problem) }
      Button("Delete study") { deleting = true }.buttonStyle(DeskLink()).disabled(session.busy)
      NavigationLink("How Deep study works", value: StudyRoute.help).buttonStyle(DeskLink())
    }
  }

  private func fresh(_ selection: StudySelection) -> some View {
    Button(desk.starting ? "Starting…" : "Study these verses again") {
      Task {
        await again(selection)
        if desk.problem == nil { await session.load(account) }
      }
    }
    .buttonStyle(DeskButton(primary: true)).disabled(desk.starting || session.busy)
  }
}
