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

  init() {
    PaperBar.dress()
    DeskEntrance.shared.open()
    ReaderDiagnostics.shared.start()
  }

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
        .disclosureGroupStyle(PaperFold())
        .environment(library)
        .environment(player)
        .task { await library.receive() }
        .onChange(of: phase) { _, value in
          let phaseName =
            switch value {
            case .active: "active"
            case .inactive: "inactive"
            case .background: "background"
            @unknown default: "unknown"
            }
          ReaderDiagnostics.shared.recordScenePhase(phaseName)
          if value == .active {
            Task { await library.receive() }
          } else if value == .background {
            library.save()
            Task { await DeskEntrance.shared.refresh() }
            scheduleRefresh()
            Task { await OfflineModels.shared.releaseMemory(underPressure: false) }
          }
        }
        .onChange(of: player.failure) { _, value in
          if let value, player.story == nil {
            library.message = value
            player.failure = nil
          }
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
struct DeskView: View {
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @Environment(AccountReader.self) private var account
  let open: (Story) -> Void
  let showLibrary: () -> Void
  let importAccount: () -> Void
  let keep: (URL) -> Void
  let keepText: (Story) -> Void
  let openCopy: (String) -> Void
  @State private var choosingPDF = false
  @State private var pendingRemoval: URL?
  @State private var page: WaitingPage?
  @State private var pasting: WaitingPage?
  @State private var results: [UUID] = []
  @State private var adding = false
  @State private var shelf = Shelf.unread
  @State private var search = ""
  @State private var removal: Story?
  @State private var leaving: ShelfRow?
  @State private var path = NavigationPath()
  @State private var cursor: String?
  @FocusState private var finding: Bool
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

  private func books(in rows: [Story]) -> [ShelfRow] {
    guard search.isEmpty, let owner = library.activeAccount else { return [] }
    let all = OfflineCopies(library.stories)
    return OfflineCopies(rows).shelf(adding: [], owner: owner).compactMap { book in
      let parts = all.chapters(of: book.id).values
      if shelf == .finished, parts.contains(where: { !$0.finished }) { return nil }
      var book = book
      book.details = ["Book", parts.count == 1 ? "1 part" : "\(parts.count) parts"]
      return book
    }
  }

  var body: some View {
    let rows = filtered
    let books = books(in: rows)
    NavigationStack(path: $path) {
      PaperList(plain: true) {
        if let failure = library.loadFailure {
          PaperBlank {
            Label("Your downloads didn’t open", systemImage: "book.closed")
          } description: {
            Text(failure)
          } actions: {
            Button("Try again") { Task { await library.receive() } }
              .buttonStyle(DeskButton())
          }.listRowSeparator(.hidden)
        }
        if !library.pending.isEmpty {
          Section("Waiting for download") {
            ForEach(library.pending, id: \.self) { url in
              HStack {
                VStack(alignment: .leading) {
                  Link(url.absoluteString, destination: url).lineLimit(2).truncationMode(.middle)
                  if let problem = library.failures[url] {
                    Text(problem).font(.footnote).foregroundStyle(DeskColor.muted)
                    if problem.localizedCaseInsensitiveContains("paste") {
                      Button("Paste the text") { pasting = WaitingPage(url: url) }
                        .buttonStyle(.borderless)
                    }
                    Button("Open page") { page = WaitingPage(url: url) }.buttonStyle(.borderless)
                    Button("Add to my account") { keep(url) }.buttonStyle(.borderless)
                  }
                }
                Spacer()
                if library.loading.contains(url) {
                  ProgressView()
                } else {
                  Button("Try again") { Task { await library.fetch(url) } }.buttonStyle(
                    DeskButton())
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
        if account.signedIn, search.isEmpty { OfflineFold().listRowSeparator(.hidden) }
        ForEach(books) { book in
          NavigationLink(value: BookRoute(id: book.id, title: book.title)) {
            VStack(alignment: .leading, spacing: 9) {
              Text(book.details.joined(separator: " · ")).font(.subheadline)
                .foregroundStyle(DeskColor.muted)
              Text(book.title).font(.system(.title2, design: .serif, weight: .semibold))
            }.padding(.vertical, 12)
          }
          .id("book:" + book.id)
          .listCursor(cursor == "book:" + book.id)
          .contextMenu {
            Button("Delete offline copy", systemImage: "trash", role: .destructive) {
              leaving = book
            }
          }
        }
        if rows.isEmpty, library.loadFailure == nil {
          PaperBlank {
            Label(
              search.isEmpty
                ? (library.stories.isEmpty ? "A place to read" : "Nothing here yet") : "No matches",
              systemImage: "book.pages")
          } description: {
            Text(
              library.stories.isEmpty
                ? "Share a link, open a PDF or paste text. Unread articles and books from your account arrive on their own."
                : "Try another shelf or search your library.")
          } actions: {
            if library.stories.isEmpty {
              Button("Add an article") { adding = true }.buttonStyle(DeskButton(primary: true))
              Button("Open PDF") { choosingPDF = true }.buttonStyle(DeskButton())
              Button(account.signedIn ? "Sync now" : "Sign in to get your library") {
                importAccount()
              }.buttonStyle(DeskButton())
            }
          }.listRowSeparator(.hidden)
        }
        let items = search.isEmpty ? rows.filter { $0.sync?.unit == nil } : rows
        ForEach(items) { story in
          Button {
            open(story)
          } label: {
            StoryRow(story: story, resume: lastRead == story.id.uuidString && !story.finished)
          }
          .buttonStyle(.plain)
          .id(story.id.uuidString)
          .listCursor(cursor == story.id.uuidString)
          .swipeActions(edge: .leading) {
            Button(story.favorite ? "Remove from Loved" : "Love", systemImage: "heart.fill") {
              change(story) { $0.favorite.toggle() }
            }.tint(DeskColor.pencil)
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
            if story.accountID == nil {
              if let id = story.remoteID {
                Button("Open my account’s copy", systemImage: "book") { openCopy(id) }
              } else if let url = story.url, url.isArticle {
                Button("Add to my account", systemImage: "tray.and.arrow.up") { keep(url) }
              } else {
                Button("Add to my account", systemImage: "tray.and.arrow.up") { keepText(story) }
              }
            }
            if let url = story.url { ShareLink(item: url) }
            Button("Delete offline copy", systemImage: "trash", role: .destructive) {
              removal = story
            }
          }
        }
      }
      .listStyle(.plain)
      .navigationTitle("Downloads").navigationBarTitleDisplayMode(.large)
      .searching($search, prompt: "Articles, authors and notes", focus: $finding)
      .listKeys(
        books.map { book in
          ListStop(id: "book:" + book.id) { path.append(BookRoute(id: book.id, title: book.title)) }
        }
          + (search.isEmpty ? rows.filter { $0.sync?.unit == nil } : rows).map { story in
            ListStop(id: story.id.uuidString) { open(story) }
          },
        at: $cursor, search: $finding,
        turn: { shelf = shelf.turned($0) })
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button(account.owner == nil ? "Sign in" : "Library") { showLibrary() }
        }
        ToolbarItem(placement: .primaryAction) {
          Menu {
            Button("Add link or text", systemImage: "plus") { adding = true }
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
      .question(
        "Remove this waiting download?",
        isPresented: Binding(
          get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }),
        presenting: pendingRemoval
      ) { url in
        Button("Remove", role: .destructive) {
          do { try library.dismiss(url) } catch { library.message = error.plain }
        }
        Button("Cancel", role: .cancel) {}
      } message: { url in
        Text(url.absoluteString)
      }
      .question(
        "Delete this article and its notes from this device?",
        isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
        presenting: removal
      ) { item in
        Button("Delete offline copy", role: .destructive) {
          if player.story?.id == item.id { player.stop() }
          library.delete(item.id)
        }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text(
          "If you saved this to your account, that copy stays there. You’ll lose your local notes.")
      }
      .navigationDestination(for: BookRoute.self) { book in
        BookChapters(articleID: book.id, title: book.title, open: open)
      }
      .question(
        "Delete this book from this device?",
        isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
        presenting: leaving
      ) { book in
        Button("Delete offline copy", role: .destructive) {
          Task { await account.offline.remove(book: book.id) }
        }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text(
          "It stays in your account. Parts with changes your account doesn’t have yet stay here too.")
      }
      .sheet(isPresented: $adding) { ImportView() }
      .sheet(item: $pasting) { ImportView(replacing: $0.url) }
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
        if story.favorite { Image(systemName: "heart.fill").foregroundStyle(MarkColor.pen) }
        Text("\(story.minutes) min")
        Image(systemName: "checkmark.circle").accessibilityLabel("Available offline")
      }.font(.subheadline).foregroundStyle(resume ? DeskColor.ink : DeskColor.muted)
      Text(story.title).font(
        .system(resume ? .largeTitle : .title2, design: .serif, weight: .semibold))
      Text(story.paragraphs[story.position]).font(.body).lineLimit(2).foregroundStyle(
        DeskColor.muted)
      if story.position > 0 {
        ProgressView(value: Double(story.position + 1), total: Double(story.paragraphs.count))
      }
    }.padding(.vertical, 12).contentShape(Rectangle())
  }
}

struct ImportView: View {
  @Environment(Library.self) private var library
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var draft: ArticleDraft
  @State private var leaving = false

  init(replacing url: URL? = nil) { _draft = State(initialValue: ArticleDraft(replacing: url)) }

  var body: some View {
    NavigationStack {
      PaperForm {
        Group {
          Picker("Source", selection: $draft.pasting) {
            Text("Web link").tag(false)
            Text("Text").tag(true)
          }.pickerStyle(.segmented)
          if account.signedIn {
            Picker("Keep in", selection: $draft.deviceOnly) {
              Text("Your account").tag(false)
              Text("This device only").tag(true)
            }.followsTheme().accessibilityIdentifier("article.destination")
            if draft.needsSignIn(account) { Problem(ArticleDraft.signIn) }
          }
          if draft.pasting {
            TextField("Title", text: $draft.title, prompt: .quiet("Title"))
            TextEditor(text: $draft.text).accessibilityLabel("Article text").frame(minHeight: 180)
          } else {
            TextField("Web address", text: $draft.link, prompt: .quiet("https://")).keyboardType(
              .URL
            ).plainInput()
          }
        }.disabled(draft.saving)
        if draft.saving { ProgressView("Saving to your account") }
        if let problem = draft.problem, !draft.needsSignIn(account) { Problem(problem) }
      }
      .onChange(of: account.owner) { if account.owner != nil { draft.clearSignInRequest() } }
      .navigationTitle("Add an article")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(draft.saving ? "Stop" : "Cancel") {
            if draft.saving {
              draft.stop()
            } else if draft.started {
              leaving = true
            } else {
              dismiss()
            }
          }
          .question(
            "Discard this article?", isPresented: $leaving
          ) {
            Button("Discard", role: .destructive) { dismiss() }
            Button("Keep writing", role: .cancel) {}
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            Task { if await draft.save(to: account, library) { dismiss() } }
          }.disabled(!draft.complete || draft.needsSignIn(account))
        }
      }
    }
    .escape(
      {
        if draft.saving {
          draft.stop()
        } else if draft.started {
          leaving = true
        } else {
          dismiss()
        }
      }, when: !leaving)
    .interactiveDismissDisabled(draft.saving || draft.started).tint(DeskColor.ink)
    .onDisappear { if draft.saved { library.message = "Saved to your account." } }
  }
}
