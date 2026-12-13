import SwiftUI

enum StudyRoute: Hashable {
  case study(String, String)
  case help
}

struct DeepStudy: View {
  let story: Story
  let jump: (Int) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var desk = StudyDesk()
  @State private var path = [StudyRoute]()
  @State private var first: Int?
  @State private var last: Int?
  private let verses: [StudyVerse]

  init(story: Story, jump: @escaping (Int) -> Void) {
    self.story = story
    self.jump = jump
    verses = story.studyVerses
    let range = StudySelection.suggested(in: story)
    _first = State(initialValue: range?.first.id)
    _last = State(initialValue: range?.last.id)
  }

  var body: some View {
    NavigationStack(path: $path) {
      PaperList {
        if account.holds(story), !verses.isEmpty {
          choice
          history
        } else if account.owner == nil {
          Problem("Sign in to study this passage.")
        } else {
          Problem("Deep study needs a Bible passage that is saved in your account.")
        }
        Section { NavigationLink("How Deep study works", value: StudyRoute.help) }
      }
      .navigationTitle("Deep study").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
      .navigationDestination(for: StudyRoute.self) { route in
        switch route {
        case .help: DeepStudyHelp()
        case .study(let id, let title): page(id, title)
        }
      }
      .task(id: Listing(owner: account.owner, top: path.isEmpty)) {
        if path.isEmpty { await desk.load(story, account) }
      }
      .task(id: account.owner) { await desk.findSource(story, account) }
      .onChange(of: account.owner) { path = [] }
      .onChange(of: path) { desk.refuse(nil) }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
  }

  private struct Listing: Hashable {
    let owner: String?
    let top: Bool
  }

  private func page(_ id: String, _ title: String) -> some View {
    StudyPage(
      session: StudySession(id), title: title, desk: desk,
      anchor: { verse in
        guard let paragraph = story.paragraph(ofVerse: verse) else { return }
        dismiss()
        jump(paragraph)
      },
      again: { await start($0) },
      removed: {
        desk.forget(id)
        path = []
      }
    ).id(id)
  }

  private var choice: some View {
    Section {
      Picker("First verse", selection: $first) {
        ForEach(verses) { Text($0.label).tag(Optional($0.id)) }
      }
      Picker("Last verse", selection: $last) {
        ForEach(endings) { Text($0.label).tag(Optional($0.id)) }
      }
      Button(desk.starting ? "Starting the study…" : "Start study") {
        Task { await start(nil) }
      }.buttonStyle(DeskButton(primary: true)).disabled(desk.starting)
      if let problem = desk.problem { Problem(problem) }
    } header: {
      Text("Verses to study")
    } footer: {
      Text(
        "A study reads the World English Bible, even when you read another edition. Each new study uses your AI provider and can cost money."
      ).foregroundStyle(DeskColor.muted)
    }
    .pickerStyle(.menu).tint(DeskColor.ink)
    .onChange(of: first) {
      if !endings.contains(where: { $0.id == last }) { last = first }
    }
  }

  private var endings: [StudyVerse] {
    guard let start = verses.first(where: { $0.id == first }) else { return [] }
    return verses.filter {
      $0.chapter == start.chapter && $0.verse >= start.verse
        && $0.verse < start.verse + StudySelection.limit
    }
  }

  private var history: some View {
    Section {
      if desk.failed {
        RetryRow(message: "Couldn’t load your saved studies.") {
          Task { await desk.load(story, account) }
        }
      } else if !desk.loaded {
        ProgressView("Loading saved studies…")
      } else if desk.past.isEmpty {
        Text("No deep studies for this passage yet.")
      }
      ForEach(desk.past) { item in
        NavigationLink(value: StudyRoute.study(item.studyId, item.selection.label)) {
          VStack(alignment: .leading, spacing: 4) {
            Text(item.selection.label).font(.system(.body, design: .serif))
            Text(item.detail).font(.footnote).foregroundStyle(DeskColor.muted)
          }
        }
      }
    } header: {
      Text("Saved studies")
    } footer: {
      if desk.past.count == StudyDesk.history {
        Text("Showing the 20 most recent studies for this passage.")
          .foregroundStyle(DeskColor.muted)
      } else if !desk.past.isEmpty {
        Text("Opening a saved study does not run it again.").foregroundStyle(DeskColor.muted)
      }
    }
  }

  private func start(_ chosen: StudySelection?) async {
    do {
      let selection = try chosen ?? picked()
      guard let id = await desk.start(selection, story, account) else {
        await desk.load(story, account)
        return
      }
      path = [.study(id, selection.label)]
    } catch { desk.refuse(error.localizedDescription) }
  }

  private func picked() throws -> StudySelection {
    guard let start = verses.first(where: { $0.id == first }),
      let end = verses.first(where: { $0.id == last })
    else { throw Refusal(reason: "Choose the verses to study.") }
    return try StudySelection(from: start, to: end, in: story)
  }
}
