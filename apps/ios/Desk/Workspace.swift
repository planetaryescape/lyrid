import CoreSpotlight
import LocalAuthentication
import SwiftUI
import WebKit

struct Workspace: View {
  @Environment(Library.self) private var library
  @Environment(Narrator.self) private var player
  @State private var account = AccountReader()
  @State private var article: Story?
  @State private var startAt: Int?
  @State private var focusing: Notebook.Place?
  @State private var visits = 0
  @State private var tab = Room.desk
  @State private var adding = false
  @AppStorage("lastRead") private var lastRead = ""
  @State private var signingIn = false
  @State private var afterSignIn: (() -> Void)?
  @State private var opening = StoryOpening()
  @State private var wanted: Notebook.Place?
  @State private var showDownloads = false
  @State private var unlocking = false
  @Environment(\.scenePhase) private var phase
  @Environment(\.openURL) private var openURL
  @State private var choosingPDF = false
  @State private var libraryRequest: LibraryRequest?
  @State private var destination: Destination?
  @State private var book: BookUpload?
  @State private var offered: URL?
  @State private var afterBook: Story?
  @State private var look = DeskLook.shared
  @State private var celebration = PageCelebration()
  private let door = DeskDoor.shared
  enum Destination: Hashable { case room, feeds, settings, bible, dictionary, readers, setup, display }
  enum Room { case desk, library, notes }

  private var entrance: some View {
    ZStack {
      AccountConnection(reader: account).opacity(0).allowsHitTesting(false)
        .accessibilityHidden(true)
      desk
    }
    .documentImporter(isPresented: $choosingPDF, offered: $offered) { book = BookUpload(file: $0) }
    .onOpenURL(perform: arrive)
    .onContinueUserActivity(CSSearchableItemActionType) { activity in
      let id = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String
      if let id = id.flatMap(UUID.init) { door.errand = .story(id) }
    }
    .onChange(of: door.errand, initial: true) { _, errand in answer(errand) }
    .onChange(of: account.offlineOwner) {
      DeskEntrance.shared.publish()
      answer(door.errand)
    }
    .sheet(item: $book, onDismiss: openBook) { upload in
      BookUploadSheet(
        upload: upload,
        open: { story in
          afterBook = story
          book = nil
        },
        signIn: {
          book = nil
          signIn { book = upload }
        })
    }
    .overlay {
      if library.importingPDF || arriving || opening.active != nil {
        ProgressView(library.importingPDF ? "Reading PDF" : "Opening")
          .font(.system(.body, design: .serif)).foregroundStyle(DeskColor.ink)
          .padding(20).background(DeskColor.surface, in: .rect(cornerRadius: 10))
          .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
      }
    }
    .onChange(of: library.stories.map(\.id)) { if arriving { answer(door.errand) } }
    .onChange(of: library.failures) { if arriving { answer(door.errand) } }
  }

  @ViewBuilder private var listening: some View {
    if let story = player.story {
      PlayerBar(story: story) { read(story, at: player.index) }
        .padding(.horizontal).padding(.bottom, 5)
    }
  }

  var body: some View {
    covered
      .alert(
        "Couldn’t open this article",
        isPresented: Binding(
          get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
      ) {
        if let wanted { Button("Try again") { open(wanted) } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(opening.failure ?? "")
      }
      .environment(account)
      .environment(celebration)
      .toggleStyle(PaperSwitch())
      .preferredColorScheme(look.theme.scheme)
  }

  private var covered: some View {
    entrance
      .onChange(of: library.pdfToOpen, initial: true) { _, id in
        guard let id, let story = library.stories.first(where: { $0.id == id }) else { return }
        library.pdfToOpen = nil
        read(story)
      }
      .onAppear {
        account.library = library
        if let owner = account.owner { library.activate(owner) }
        account.reconnect()
        library.onSave = { [weak account = account] in account?.queueSync() }
      }
      .onChange(of: library.activeAccount) { old, key in
        if let old, old != key {
          if player.story?.accountID != nil { player.stop() }
          if article?.accountID != nil { article = nil }
          tab = .desk
        }
        answer(door.errand)
      }
      .onChange(of: account.owner) { previous, _ in
        guard previous != nil else { return }
        destination = nil
        showDownloads = false
      }
      .onChange(of: library.loadFailure) { answer(door.errand) }
      .fullScreenCover(item: $article) { original in
        NavigationStack {
          Reader(
            story: binding(original), startAt: startAt, focusing: focusing, changeChapter: { read($0) },
            visit: visit, turn: turn
          )
          .id("\(original.id)\(visits)")
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Back", systemImage: "chevron.backward") { article = nil }
            }
          }
          .safeAreaInset(edge: .bottom) { listening }
        }
        .celebrates(celebration)
      }
      .celebrates(celebration, when: article == nil)
      .task(id: "\(account.owner ?? "")-\(phase == .active)-\(article != nil)") {
        guard phase == .active else { return }
        await celebration.follow(account, every: .seconds(article == nil ? 60 : 30))
      }
      .sheet(isPresented: $adding) { ImportView() }
      .sheet(
        isPresented: $signingIn,
        onDismiss: {
          let next = afterSignIn
          afterSignIn = nil
          if account.owner != nil { next?() }
        }
      ) { SignIn() }
      .onChange(of: phase) { _, newValue in
        if newValue == .active {
          account.reconnect()
          account.queueSync()
        }
      }
  }

  private func arrive(_ url: URL) {
    if !url.isFileURL {
      if let errand = DeskErrand(url) { door.errand = errand }
    } else if BookUpload.isBook(url) {
      article = nil
      adding = false
      signingIn = false
      book = BookUpload(file: url)
    } else {
      if account.owner != nil {
        article = nil
        adding = false
        signingIn = false
      }
      offered = url
    }
  }

  private func openBook() {
    guard let story = afterBook else { return }
    afterBook = nil
    read(story)
  }

  private func home() {
    article = nil
    adding = false
    signingIn = false
    book = nil
    destination = nil
    tab = .desk
  }

  private func answer(_ errand: DeskErrand?) {
    guard let errand, library.loadFailure == nil else { return }
    switch errand {
    case .desk:
      door.errand = nil
      home()
    case .time: home()
    case .pdf:
      door.errand = nil
      home()
      choosingPDF = true
    case .resume: meet(nil, listening: false)
    case .story(let id): meet(id, listening: false)
    case .listen(let id): meet(id, listening: true)
    case .saved(let url): openSaved(url)
    }
  }

  private var arriving: Bool { if case .saved = door.errand { true } else { false } }

  private func openSaved(_ url: URL) {
    let saved = library.stories.first { $0.accountID == nil && $0.url?.secured == url.secured }
    if let saved {
      door.errand = nil
      home()
      read(saved)
    } else if library.failures[url] != nil {
      door.errand = nil
      home()
      tab = .library
      showDownloads = true
    } else {
      if (try? Inbox.links())?.contains(url) != true { door.errand = nil }
      home()
    }
  }

  private func meet(_ id: UUID?, listening: Bool) {
    switch DeskEntrance.shared.find(id) {
    case .found(let story):
      door.errand = nil
      adding = false
      signingIn = false
      book = nil
        if listening { player.start(story, at: story.audioPosition) }
      read(story, at: listening ? story.audioPosition : nil)
    case .empty:
      door.errand = nil
      home()
      if id != nil { library.message = "This article is no longer on this device." }
    case .locked: home()
    }
  }

  private func unlockDownloads() {
    guard !unlocking, let previous = account.offlineOwner else { return }
    unlocking = true
    Task {
      defer { unlocking = false }
      do {
        let unlocked = try await LAContext().evaluatePolicy(
          .deviceOwnerAuthentication, localizedReason: "Read your account downloads offline")
        if unlocked && account.owner == nil && account.offlineOwner == previous {
          library.activate(previous)
        }
      } catch let error as LAError
        where [.userCancel, .systemCancel, .appCancel].contains(error.code)
      {
        return
      } catch {
        library.message =
          "Unlock this device with a passcode or sign in online to see your account downloads."
      }
    }
  }

  private func downloadUnread() {
    guard account.owner != nil else {
      signIn(downloadUnread)
      return
    }
    guard !library.busy else { return }
    library.busy = true
    Task {
      defer { library.busy = false }
      do {
        let count = try await account.downloadUnread()
        library.message =
          count == 0
          ? "No new articles to download."
          : "Downloaded \(count) \(count == 1 ? "article" : "articles")."
      } catch { library.message = error.localizedDescription }
    }
  }

  private func signIn(_ next: (() -> Void)? = nil) {
    afterSignIn = next
    signingIn = true
  }

  private func visit(_ url: URL) {
    guard let route = DeskRoute(url) else {
      openURL(url)
      return
    }
    switch route {
    case .article(let place): open(place)
    case .library(let request):
      show(.library)
      libraryRequest = request
    case .shelves: show(.library)
    case .notes: show(.notes)
    case .room: show(.desk, .room)
    case .feeds: show(.desk, .feeds)
    case .bible: show(.desk, .bible)
    case .settings: show(.desk, .settings)
    case .readers: show(.desk, .readers)
    case .setup: show(.desk, .setup)
    case .display: show(.desk, .display)
    case .desk: home()
    }
  }

  private func show(_ room: Room, _ choice: Destination? = nil) {
    article = nil
    showDownloads = false
    tab = room
    destination = choice
  }

  private func open(_ place: Notebook.Place) {
    guard account.owner != nil else {
      signIn { open(place) }
      return
    }
    wanted = place
    opening.begin(place.article) {
      try await AccountCopy.open(
        place.article, unit: place.unit, signedIn: true, stories: library.stories,
        read: { try await account.readArticle($0, unit: $1) }
      ) { story in
        read(
          story,
          at: place.quote.isEmpty && place.paragraph == nil ? nil : place.index(in: story),
          focusing: place)
      }
    }
  }

  private func turn(_ reference: String, _ version: Int?) {
    guard account.owner != nil else {
      signIn { turn(reference, version) }
      return
    }
    opening.begin(reference) {
      var args: [String: Any] = ["reference": reference]
      if let version { args["versionId"] = version } else { args["translation"] = "web" }
      let id: String = try await account.invoke("action", "actions/bible:openReading", args)
      read(try await account.readArticle(id))
    }
  }

  private func keep(_ url: URL) {
    guard account.owner != nil else {
      signIn { keep(url) }
      return
    }
    opening.begin(url.absoluteString) {
      _ = try await account.saveLink(url)
      library.message = "Saved to your account."
    }
  }

  @ViewBuilder private var desk: some View {
    if let failure = library.loadFailure {
      ContentUnavailableView {
        Label("Couldn’t open your downloads", systemImage: "book.closed")
      } description: {
        Text(failure)
      } actions: {
        Button("Try again") { Task { await library.receive() } }.buttonStyle(DeskButton())
      }
    } else {
      TabView(selection: $tab) {
        Tab("Desk", systemImage: "book", value: Room.desk) {
          NavigationStack {
            OfflineDesk(
              lastRead: lastRead, open: { read($0) }, add: { adding = true },
              importAccount: downloadUnread, signIn: { signIn() }, visit: visit,
              choose: { choosingPDF = true }
            )
            .navigationTitle("Marginalia").navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $destination) { choice in
              switch choice {
              case .dictionary: DeviceDictionary(open: { read($0, at: $1) })
              case .room: ReadingRoom(
                  open: { read($0, at: $0.position) }, visit: visit, signIn: { signIn() })
              case .feeds: FeedSources()
              case .bible: BibleShelf(visit: visit)
              case .settings: ReaderSettings()
              case .readers: ReaderAccessView()
              case .setup: OwnerSetup()
              case .display: ReadingDisplay(visit: visit)
              }
            }
            .toolbar {
              ToolbarItem(placement: .topBarLeading) {
                Menu {
                  if account.owner != nil {
                    Button("Reading room", systemImage: "chart.bar") {
                      destination = .room
                    }
                    Button("Bible", systemImage: "book.closed") {
                      destination = .bible
                    }
                    Button("Sources", systemImage: "newspaper") {
                      destination = .feeds
                    }
                    Button("Sync changes", systemImage: "arrow.triangle.2.circlepath") {
                      Task { await account.flush() }
                    }
                  } else {
                    Button("Sign in", systemImage: "person.crop.circle") { signIn() }
                  }
                  Button("Device dictionary", systemImage: "character.book.closed") {
                    destination = .dictionary
                  }
                  Button("Settings", systemImage: "gearshape") { destination = .settings }
                  Button("Downloads", systemImage: "arrow.down.circle") {
                    showDownloads = true
                    tab = .library
                  }
                } label: {
                  Label("Account", systemImage: "person.crop.circle")
                }
              }
              ToolbarItem(placement: .primaryAction) {
                Menu {
                  Button("Open PDF or EPUB", systemImage: "doc.richtext") { choosingPDF = true }
                  Button("Add link or text", systemImage: "plus") { adding = true }
                  Button(
                    "Download unread articles", systemImage: "arrow.down.circle",
                    action: downloadUnread
                  ).disabled(library.busy)
                } label: {
                  Label("Add", systemImage: "plus")
                }
              }
            }
            .safeAreaInset(edge: .bottom) {
              if account.owner == nil && library.activeAccount == nil && account.offlineOwner != nil
              {
                Button(
                  "Unlock offline downloads", systemImage: "lock.open", action: unlockDownloads
                )
                .disabled(unlocking).font(.subheadline)
              } else if let issue = account.syncIssue {
                Button("Sync interrupted. Review") { library.message = issue }
                  .font(.subheadline)
              } else if !library.pending.isEmpty {
                Button(
                  library.loading.isEmpty ? "Review waiting downloads" : "Downloading articles…"
                ) {
                  showDownloads = true
                  tab = .library
                }.font(.subheadline)
              }
            }
          }
          .safeAreaInset(edge: .bottom) { listening }
        }
        Tab("Library", systemImage: "books.vertical", value: Room.library) {
          Group {
            if account.owner != nil && !showDownloads {
              AccountLibrary(
                open: { read($0) }, downloads: { showDownloads = true }, visit: visit, signIn: { signIn() },
                request: $libraryRequest)
            } else {
              DeskView(
                open: { read($0) },
                showLibrary: {
                  if account.owner == nil { signIn() } else { showDownloads = false }
                }, importAccount: downloadUnread, keep: keep,
                openCopy: { visit(AccountCopy.address($0)) })
            }
          }
          .safeAreaInset(edge: .bottom) { listening }
        }
        Tab("Notes", systemImage: "pencil.line", value: Room.notes) {
          AccountNotes(open: { read($0, at: $1, focusing: $2) }, visit: visit)
            .safeAreaInset(edge: .bottom) { listening }
        }
      }.tint(DeskColor.ink)
    }
  }

  private func binding(_ original: Story) -> Binding<Story> {
    Binding(
      get: { library.stories.first { $0.id == original.id } ?? original },
      set: { value in
        if let index = library.stories.firstIndex(where: { $0.id == value.id }) {
          library.stories[index] = value
        }
      })
  }

  private func read(_ story: Story, at index: Int? = nil, focusing place: Notebook.Place? = nil) {
    door.errand = nil
    if place == nil && article?.id == story.id && player.story?.id == story.id {
      player.followRequest += 1
      return
    }
    if article?.id == story.id { visits += 1 }
    focusing = place
    lastRead = story.id.uuidString
    startAt = index
    article = library.stories.first { $0.id == story.id } ?? story
    if let recent = account.lastRefresh, recent.id == story.id,
      Date().timeIntervalSince(recent.date) < 5
    {
      return
    }
    if story.accountID != nil && story.accountID == account.owner {
      Task {
        do { try await account.reconcile(story.id, refresh: true) } catch {
          account.syncIssue = error.localizedDescription
        }
      }
    }
  }
}

struct LocalNotes: View {
  @Environment(Library.self) var library
  let open: (Story, Int) -> Void
  var body: some View {
    let marked = library.stories.filter {
      !$0.landmarks.isEmpty || !$0.keptThreads.isEmpty || $0.reflection?.isEmpty == false
    }
    NavigationStack {
      PaperList(plain: true) {
        ForEach(marked) { story in
          Section(story.title) {
            ForEach(story.landmarks.sorted(), id: \.self) { index in
              if story.paragraphs.indices.contains(index) {
                Button {
                  open(story, index)
                } label: {
                  VStack(alignment: .leading, spacing: 8) {
                    if let note = story.notes[index] {
                      Text(note).foregroundStyle(DeskColor.pencil)
                    }
                    ForEach(story.accountNotes(at: index), id: \._id) {
                      Text($0.contentPlain).foregroundStyle(DeskColor.pencil)
                    }
                    Text(story.paragraphs[index]).font(.system(.body, design: .serif)).italic()
                      .lineLimit(3)
                    ForEach(story.threads(at: index).filter(\.kept)) {
                      Text("Marginalia · " + $0.preview).font(.callout)
                        .foregroundStyle(DeskColor.muted)
                    }
                    if let answer = story.keptAnswers?[index] {
                      Text("Marginalia · " + AnswerText.plain(answer)).font(.callout).foregroundStyle(DeskColor.muted)
                    }
                  }
                }.buttonStyle(.plain)
              }
            }
            ForEach(story.keptThreads.filter { $0.paragraph == nil }) { thread in
              Button {
                open(story, 0)
              } label: {
                Text("Marginalia · " + thread.preview).font(.callout)
                  .foregroundStyle(DeskColor.muted)
              }.buttonStyle(.plain)
            }
            if let reflection = story.reflection, !reflection.isEmpty {
              Button(reflection) { open(story, story.paragraphs.count) }
            }
          }
        }
      }.listStyle(.plain).navigationTitle("Notes")
        .overlay {
          if marked.isEmpty {
            ContentUnavailableView(
              "No notes yet", systemImage: "pencil.line",
              description: Text("Tap a paragraph in a download to keep a thought."))
          }
        }
    }
  }
}
