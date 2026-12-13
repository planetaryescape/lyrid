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
struct DeskView: View {
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  let open: (Story) -> Void
  let showLibrary: () -> Void
  let importAccount: () -> Void
  let keep: (URL) -> Void
  let openCopy: (String) -> Void
  @State private var choosingPDF = false
  @State private var pendingRemoval: URL?
  @State private var page: WaitingPage?
  @State private var results: [UUID] = []
  @State private var adding = false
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
                    Text(problem).font(.footnote).foregroundStyle(DeskColor.muted)
                    Button("Open page") { page = WaitingPage(url: url) }.buttonStyle(.borderless)
                    Button("Add to my account") { keep(url) }.buttonStyle(.borderless)
                  }
                }
                Spacer()
                if library.loading.contains(url) {
                  ProgressView()
                } else {
                  Button("Retry") { Task { await library.fetch(url) } }.buttonStyle(DeskButton())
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
              Button("Add an article") { adding = true }.buttonStyle(DeskButton(primary: true))
              Button("Open PDF") { choosingPDF = true }.buttonStyle(DeskButton())
              Button("Import from Marginalia") { importAccount() }.buttonStyle(DeskButton())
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
      .navigationTitle("Downloads")
      .searchable(text: $search, prompt: "Articles, authors and notes")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Library") { showLibrary() }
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
      .sheet(isPresented: $adding) { ImportView() }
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
        if story.favorite { Image(systemName: "heart.fill").foregroundStyle(DeskColor.pencil) }
        Text("\(story.minutes) min")
        Image(systemName: "checkmark.circle").accessibilityLabel("Available offline")
      }.font(.subheadline).foregroundStyle(resume ? DeskColor.ink : DeskColor.muted)
      Text(story.title).font(
        .system(resume ? .largeTitle : .title2, design: .serif, weight: .semibold))
      Text(story.paragraphs[story.position]).font(.body).lineLimit(2).foregroundStyle(DeskColor.muted)
      if story.position > 0 {
        ProgressView(value: Double(story.position + 1), total: Double(story.paragraphs.count))
      }
    }.padding(.vertical, 12).contentShape(Rectangle())
  }
}

struct ImportView: View {
  @Environment(Library.self) var library
  @Environment(\.dismiss) var dismiss
  @State private var input = ""
  @State private var title = ""
  @State private var textDraft = ""
  @State private var paste = false
  @State private var problem: String?
  private var draft: String { (paste ? textDraft : input).trimmed }

  var body: some View {
    NavigationStack {
      PaperForm {
        Picker("Source", selection: $paste) {
          Text("Web link").tag(false)
          Text("Text").tag(true)
        }.pickerStyle(.segmented)
        if paste {
          TextField("Title", text: $title)
          TextEditor(text: $textDraft).accessibilityLabel("Article text").frame(minHeight: 180)
        } else {
          TextField("https://", text: $input).keyboardType(.URL).plainInput()
        }
        if let problem { Problem(problem) }
      }
      .navigationTitle("Add an article")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save", action: submit).disabled(draft.isEmpty)
        }
      }
    }.tint(DeskColor.ink)
  }

  private func submit() {
    do {
      if paste {
        let lines = Story.split(draft)
        guard let first = lines.first else { throw ReaderError.empty }
        try library.add(
          Story(title: title.isEmpty ? String(first.prefix(65)) : title, paragraphs: lines))
      } else {
        guard let url = URL(string: draft), url.isArticle else { throw ReaderError.invalid }
        try Inbox.save(url)
        Task { await library.receive() }
      }
      dismiss()
    } catch { problem = error.localizedDescription }
  }
}
