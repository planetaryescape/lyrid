import BackgroundTasks
import OSLog
import SwiftUI
import UniformTypeIdentifiers

@main struct Marginalia: App {
  static let refreshTask = "xyz.planetaryescape.Marginalia.receive"
  @UIApplicationDelegateAdaptor private var delegate: DeskDelegate
  @State private var library = Library.shared
  @State private var player = Narrator.shared
  @Environment(\.scenePhase) private var phase

  init() { DeskEntrance.shared.open() }

  private func scheduleRefresh() {
    let request = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
    request.earliestBeginDate = .now.addingTimeInterval(900)
    do { try BGTaskScheduler.shared.submit(request) } catch {
      Logger(subsystem: "xyz.planetaryescape.Marginalia", category: "refresh").error(
        "Background download not scheduled: \(error.localizedDescription, privacy: .public)")
    }
  }

  var body: some Scene {
    WindowGroup {
      Workspace()
        .environment(library)
        .environment(player)
        .task { await library.receive() }
        .onChange(of: phase) { _, value in
          if value == .active {
            Task { await library.receive() }
          } else {
            library.save()
            Task { await DeskEntrance.shared.refresh() }
          }
          if value == .background { scheduleRefresh() }
        }
        .onChange(of: player.failure) { _, value in
          if let value, player.story == nil {
            library.message = value
            player.failure = nil
          }
        }
        .alert(
          "Marginalia",
          isPresented: Binding(
            get: { library.message != nil }, set: { if !$0 { library.message = nil } })
        ) {
          Button("OK") { library.message = nil }
        } message: {
          Text(library.message ?? "")
        }
    }
    .backgroundTask(.appRefresh(Self.refreshTask)) {
      await scheduleRefresh()
      await library.receive()
      await DeskEntrance.shared.refresh()
    }
  }
}

enum Shelf: String, CaseIterable {
  case unread = "Up next"
  case later = "Saved"
  case saved = "Loved"
  case finished = "Finished"
}
enum Sheet: String, Identifiable {
  case add, account
  var id: String { rawValue }
}

struct DeskView: View {
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  let open: (Story) -> Void
  let online: () -> Void
  let send: (URL) -> Void
  @State private var choosingPDF = false
  @State private var pendingRemoval: URL?
  @State private var page: WaitingPage?
  @State private var results: [UUID] = []
  @State private var sheet: Sheet?
  @State private var shelf = Shelf.unread
  @State private var search = ""
  @State private var removal: Story?
  @AppStorage("lastRead") private var lastRead = ""

  private struct SearchKey: Equatable {
    let term: String
    let stories: [Story]
  }

  var filtered: [Story] {
    var result = library.stories.filter { story in
      if !search.isEmpty {
        return results.contains(story.id)
      }
      switch shelf {
      case .unread: return !story.finished
      case .saved: return story.favorite
      case .later: return story.saved == true
      case .finished: return story.finished
      }
    }
    if shelf == .unread, search.isEmpty,
      let i = result.firstIndex(where: { $0.id.uuidString == lastRead })
    {
      let current = result.remove(at: i)
      result.insert(current, at: 0)
    }
    return result
  }

  var body: some View {
    let rows = filtered
    NavigationStack {
      PaperList(plain: true) {
        if !library.pending.isEmpty {
          Section("Waiting for download") {
            ForEach(library.pending, id: \.self) { url in
              HStack {
                VStack(alignment: .leading) {
                  Link(url.absoluteString, destination: url).lineLimit(2).truncationMode(.middle)
                  if let problem = library.failures[url] {
                    Text(problem).font(.footnote).foregroundStyle(.secondary)
                    Button("Open page") { page = WaitingPage(url: url) }.buttonStyle(.borderless)
                    if let handoff = AccountReader.handoff(url) {
                      Button("Add to account…") { send(handoff) }.buttonStyle(.borderless)
                    }
                  }
                }
                Spacer()
                if library.loading.contains(url) {
                  ProgressView()
                } else {
                  Button("Retry") { Task { await library.fetch(url) } }.buttonStyle(.bordered)
                }
              }
              .swipeActions(allowsFullSwipe: false) {
                if !library.loading.contains(url) {
                  Button("Remove", role: .destructive) { pendingRemoval = url }
                }
              }
            }
          }
        }
        if !library.stories.isEmpty && search.isEmpty {
          Picker("Shelf", selection: $shelf) {
            ForEach(Shelf.allCases, id: \.self) { Text($0.rawValue) }
          }.pickerStyle(.segmented).listRowSeparator(.hidden)
        }
        if rows.isEmpty {
          ContentUnavailableView {
            Label(
              search.isEmpty
                ? (library.stories.isEmpty ? "A place to read" : "Nothing here yet") : "No matches",
              systemImage: "book.pages")
          } description: {
            Text(
              library.stories.isEmpty
                ? "Share a link, open a PDF, paste text or bring in your unread list."
                : "Try another shelf or search your library.")
          } actions: {
            if library.stories.isEmpty {
              Button("Add an article") { sheet = .add }.buttonStyle(.glassProminent)
              Button("Open PDF") { choosingPDF = true }.buttonStyle(.glass)
              Button("Import from Marginalia") { sheet = .account }.buttonStyle(.glass)
            }
          }.listRowSeparator(.hidden)
        }
        ForEach(rows) { story in
          Button {
            open(story)
          } label: {
            StoryRow(story: story, resume: lastRead == story.id.uuidString && !story.finished)
          }
          .buttonStyle(.plain)
          .swipeActions(edge: .leading) {
            Button(story.favorite ? "Remove from Loved" : "Love", systemImage: "heart.fill") {
              change(story) { $0.favorite.toggle() }
            }.tint(.pink)
          }
          .swipeActions {
            Button(
              story.finished ? "Mark unread" : "Done",
              systemImage: story.finished ? "arrow.uturn.backward" : "checkmark"
            ) {
              change(story) {
                $0.finished.toggle()
                if !$0.finished { $0.position = 0 }
              }
            }.tint(DeskColor.track)
          }
          .contextMenu {
            Button(
              story.saved == true ? "Remove from Saved" : "Save for later", systemImage: "bookmark"
            ) {
              change(story) { $0.saved = $0.saved != true }
            }
            Button("Device voice", systemImage: "headphones") {
              player.start(story, at: story.audioPosition)
            }
            if let id = story.remoteID,
              let path = URL(string: "/read/" + id, relativeTo: AccountReader.root)?.absoluteURL
            {
              Button("Read with my account", systemImage: "book") { send(path) }
            } else if let url = story.url, let handoff = AccountReader.handoff(url) {
              Button("Add to account…", systemImage: "bookmark") { send(handoff) }
            }
            if let url = story.url { ShareLink(item: url) }
            Button("Delete offline copy", systemImage: "trash", role: .destructive) {
              removal = story
            }
          }
        }
      }
      .listStyle(.plain)
      .navigationTitle("Downloads")
      .searchable(text: $search, prompt: "Articles, authors and notes")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Library") { online() }
        }
        ToolbarItem(placement: .primaryAction) {
          Menu {
            Button("Add link or text", systemImage: "plus") { sheet = .add }
            Button("Open PDF", systemImage: "doc.richtext") { choosingPDF = true }
          } label: {
            Label("Add", systemImage: "plus")
          }
        }
      }
      .fileImporter(isPresented: $choosingPDF, allowedContentTypes: [.pdf]) { result in
        Task { await library.openPDF(result) }
      }
      .task(id: SearchKey(term: search, stories: search.isEmpty ? [] : library.stories)) {
        let term = search
        results = []
        guard !term.isEmpty else { return }
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        let snapshot = library.stories
        let matches = await Task.detached {
          snapshot.filter { story in
            ([story.title, story.source] + Array(story.notes.values) + story.paragraphs)
              .contains { $0.localizedStandardContains(term) }
          }.map(\.id)
        }.value
        if !Task.isCancelled { results = matches }
      }
      .confirmationDialog(
        "Remove this waiting download?",
        isPresented: Binding(
          get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }),
        presenting: pendingRemoval
      ) { url in
        Button("Remove", role: .destructive) {
          do { try library.dismiss(url) } catch { library.message = error.localizedDescription }
        }
      } message: { url in
        Text(url.absoluteString)
      }
      .confirmationDialog(
        "Delete this article and its notes from this device?",
        isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
        titleVisibility: .visible, presenting: removal
      ) { item in
        Button("Delete offline copy", role: .destructive) {
          if player.story?.id == item.id { player.stop() }
          library.stories.removeAll { $0.id == item.id }
          library.save()
        }
      } message: { _ in
        Text(
          "If you saved this to your account, that copy stays there. You’ll lose your local notes.")
      }
      .sheet(item: $sheet) { item in
        ImportView(account: item == .account)
      }
      .sheet(item: $page) { PageSave(url: $0.url) }
    }
  }

  func change(_ story: Story, _ update: (inout Story) -> Void) {
    guard let index = library.stories.firstIndex(where: { $0.id == story.id }) else { return }
    update(&library.stories[index])
    library.save()
  }
}

struct StoryRow: View {
  let story: Story
  let resume: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack {
        Text(resume ? "Continue reading" : story.source).lineLimit(1)
        Spacer()
        if story.favorite { Image(systemName: "heart.fill").foregroundStyle(.pink) }
        Text("\(story.minutes) min")
        Image(systemName: "checkmark.circle").accessibilityLabel("Available offline")
      }.font(.subheadline).foregroundStyle(resume ? Color.accentColor : .secondary)
      Text(story.title).font(
        .system(resume ? .largeTitle : .title2, design: .serif, weight: .semibold))
      Text(story.paragraphs[story.position]).font(.body).lineLimit(2).foregroundStyle(.secondary)
      if story.position > 0 {
        ProgressView(value: Double(story.position + 1), total: Double(story.paragraphs.count))
      }
    }.padding(.vertical, 12).contentShape(Rectangle())
  }
}

struct ImportView: View {
  @Environment(Library.self) var library
  @Environment(\.dismiss) var dismiss
  let account: Bool
  @State private var input = ""
  @State private var title = ""
  @State private var password = ""
  @State private var textDraft = ""
  @State private var importTask: Task<Void, Never>?
  @State private var submitting = false
  @State private var code = ""
  @State private var challenge = false
  @State private var recovery = false
  private var draft: String { paste ? textDraft : input }
  @State private var paste = false
  @State private var errorText = ""

  var body: some View {
    NavigationStack {
      PaperForm {
        if account {
          Section {
            TextField("Email", text: $input).textContentType(.username).keyboardType(.emailAddress)
              .textInputAutocapitalization(.never)
            SecureField("Password", text: $password).textContentType(.password)
            Link("Privacy policy", destination: AccountReader.root.appending(path: "privacy"))
            if challenge {
              Toggle("Use recovery code", isOn: $recovery)
              TextField(recovery ? "Recovery code" : "Authenticator code", text: $code)
                .textContentType(.oneTimeCode).textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            }
          } footer: {
            Text(
              "Copy the newest 100 unread articles from reader.bhekani.com. Downloads from all accounts share this device. Local notes and progress do not sync. Device backups can include them. Your password is not saved."
            )
          }
        } else {
          Picker("Source", selection: $paste) {
            Text("Web link").tag(false)
            Text("Text").tag(true)
          }.pickerStyle(.segmented)
          if paste {
            TextField("Title", text: $title)
            TextEditor(text: $textDraft).accessibilityLabel("Article text").frame(minHeight: 180)
          } else {
            TextField("https://", text: $input).keyboardType(.URL).textInputAutocapitalization(
              .never
            ).autocorrectionDisabled()
          }
        }
        if !errorText.isEmpty { Text(errorText).foregroundStyle(.red) }
        if library.busy { ProgressView("Downloading articles") }
      }
      .interactiveDismissDisabled(submitting)
      .navigationTitle(account ? "Import unread" : "Add an article")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            importTask?.cancel()
            dismiss()
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(account ? "Import" : "Save") {
            guard !submitting else { return }
            submitting = true
            importTask = Task { await submit() }
          }
          .disabled(
            draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || library.busy
              || submitting || (challenge && code.isEmpty)
              || account && password.isEmpty)
        }
      }
    }
  }

  func submit() async {
    defer { submitting = false }
    do {
      let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
      if account {
        let result: (added: Int, skipped: Int)
        if challenge {
          try await DeskService.verify(code: code, recovery: recovery)
          result = try await library.refresh()
        } else {
          result = try await library.refresh(email: trimmed, password: password)
        }
        let count = result.added
        let message =
          count == 0
          ? "No new articles to download."
          : "Downloaded \(count) \(count == 1 ? "article" : "articles")."
        library.message =
          result.skipped == 0
          ? message : message + " Skipped \(result.skipped) without readable text."
      } else if paste {
        let lines = Story.split(trimmed)
        guard let first = lines.first else { throw ReaderError.empty }
        try library.add(
          Story(title: title.isEmpty ? String(first.prefix(65)) : title, paragraphs: lines))
      } else {
        guard let url = URL(string: trimmed), url.isArticle else { throw ReaderError.invalid }
        try Inbox.save(url)
        Task { await library.receive() }
      }
      dismiss()
    } catch LoginFailure.challenge {
      challenge = true
      errorText = ""
    } catch { if !Task.isCancelled { errorText = error.localizedDescription } }
  }
}
