import CoreSpotlight
import LocalAuthentication
import SwiftUI
import WebKit

struct Workspace: View {
  @Environment(Library.self) private var library
  @Environment(Narrator.self) private var player
  @State private var account = AccountReader()
  @State private var saving = false
  @State private var saveError: String?
  @State private var article: Story?
  @State private var startAt: Int?
  @State private var tab = Room.desk
  @State private var sheet: Sheet?
  @AppStorage("waitingLinks") private var waitingLinks = Data()
  @AppStorage("lastRead") private var lastRead = ""
  @State private var offline = true
  @State private var showDownloads = false
  @State private var unlocking = false
  @Environment(\.scenePhase) private var phase
  @State private var choosingPDF = false
  @State private var libraryRequest: LibraryRequest?
  @State private var destination: Destination?
  @State private var book: BookUpload?
  @State private var afterBook: Story?
  @State private var bookAwaitingAccount: BookUpload?
  private let door = DeskDoor.shared
  enum Destination: Hashable { case room, feeds, settings, bible, dictionary }
  enum Room { case desk, library, notes }

  private var entrance: some View {
    ZStack {
      connected.safeAreaInset(edge: .bottom) { if !offline { listening } }
        .opacity(offline ? 0 : 1).allowsHitTesting(!offline).accessibilityHidden(offline)
      if offline { downloaded }
    }
    .documentImporter(isPresented: $choosingPDF) { book = BookUpload(file: $0) }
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
          bookAwaitingAccount = upload
          book = nil
          offline = false
        })
    }
    .overlay {
      if library.importingPDF || arriving {
        ProgressView(arriving ? "Opening your article" : "Reading PDF")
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
    entrance
      .onChange(of: library.pdfToOpen, initial: true) { _, id in
        guard let id, let story = library.stories.first(where: { $0.id == id }) else { return }
        library.pdfToOpen = nil
        offline = true
        read(story)
      }
      .onAppear {
        account.library = library
        if let owner = account.owner { library.activate(owner) }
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
      .onChange(of: account.owner) { previous, current in
        if previous == nil && current != nil && !account.reading {
          offline = true
          tab = .desk
        }
        destination = nil
        showDownloads = false
        if current != nil, let waiting = bookAwaitingAccount {
          bookAwaitingAccount = nil
          book = waiting
        }
      }
      .onChange(of: offline) { _, offline in
        if offline && account.owner == nil { bookAwaitingAccount = nil }
      }
      .onChange(of: library.loadFailure) { answer(door.errand) }
      .fullScreenCover(item: $article) { original in
        NavigationStack {
          Reader(
            story: binding(original), startAt: startAt, changeChapter: { read($0) },
            openAccount: { url in
              article = nil
              visit(url)
            }
          )
          .id(original.id)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Back", systemImage: "chevron.backward") { article = nil }
            }
          }
          .safeAreaInset(edge: .bottom) { listening }
        }
      }
      .sheet(item: $sheet) { item in
        ImportView(account: item == .account)
      }
      .onChange(of: library.pending) { _, waiting in
        let known = (try? JSONDecoder().decode([URL].self, from: waitingLinks)) ?? []
        if waiting.contains(where: { !known.contains($0) }) && article == nil && !account.reading {
          offline = true
        }
        waitingLinks = (try? JSONEncoder().encode(waiting)) ?? Data()
      }
      .onChange(of: account.address) { saveError = nil }
      .onChange(of: phase) { _, newValue in
        if newValue == .active {
          if account.failed { account.open(account.retryURL) }
          account.queueSync()
        }
      }
      .environment(account)
      .toggleStyle(PaperSwitch())
  }

  private func arrive(_ url: URL) {
    if !url.isFileURL {
      if let errand = DeskErrand(url) { door.errand = errand }
    } else if BookUpload.isBook(url) {
      article = nil
      sheet = nil
      book = BookUpload(file: url)
    } else {
      Task { await library.openPDF(.success(url)) }
    }
  }

  private func openBook() {
    guard let story = afterBook else { return }
    afterBook = nil
    read(story)
  }

  private func home() {
    article = nil
    sheet = nil
    book = nil
    destination = nil
    offline = true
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
      sheet = nil
      book = nil
      offline = true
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
      sheet = .account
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

  private func visit(_ url: URL) {
    destination = nil
    if account.owner != nil, let request = LibraryRequest(url) {
      showDownloads = false
      libraryRequest = request
      offline = true
      tab = .library
      return
    }
    account.open(url)
    offline = false
  }

  private var connected: some View {
    VStack(spacing: 0) {
      HStack(spacing: 16) {
        Button("Desk", systemImage: "chevron.backward") {
          offline = true
          tab = .desk
        }
        Spacer()
        if account.reading {
          Button("Download and read offline", systemImage: "square.and.arrow.down") {
            download(listen: false)
          }.labelStyle(.iconOnly).disabled(saving)
          Button("Device voice", systemImage: "headphones") { download(listen: true) }.labelStyle(
            .iconOnly
          ).disabled(
            saving)
          if let url = account.address { ShareLink(item: url).labelStyle(.iconOnly) }
        } else {
          Menu {
            Button("Reload", systemImage: "arrow.clockwise") {
              account.open(account.retryURL)
            }
            Button("Desk display", systemImage: "rectangle") {
              account.open(AccountReader.root.appending(path: "display"))
            }
            Link("Open in Safari", destination: account.address ?? AccountReader.root)
          } label: {
            Label("More", systemImage: "ellipsis").labelStyle(.iconOnly)
          }
        }
      }.font(.subheadline).buttonStyle(.borderless).tint(.primary).padding(.horizontal).frame(
        minHeight: 44)
      if let saveError { Text(saveError).font(.footnote).padding(.horizontal) }
      if account.loading || saving { ProgressView().progressViewStyle(.linear) }
      if account.failed {
        ContentUnavailableView {
          Label("Your desk is offline", systemImage: "wifi.slash")
        } description: {
          Text("Read a download or try connecting again.")
        } actions: {
          Button("Read offline") { offline = true }.buttonStyle(.glassProminent)
          Button("Retry") { account.open(account.retryURL) }
        }
      } else {
        AccountPage(reader: account).task {
          if account.address == nil && !account.loading && !account.failed { account.open() }
        }
      }
    }
  }

  @ViewBuilder private var downloaded: some View {
    if let failure = library.loadFailure {
      ContentUnavailableView {
        Label("Couldn’t open your downloads", systemImage: "book.closed")
      } description: {
        Text(failure)
      } actions: {
        Button("Return to account") { offline = false }
      }
    } else {
      TabView(selection: $tab) {
        Tab("Desk", systemImage: "book", value: Room.desk) {
          NavigationStack {
            OfflineDesk(
              lastRead: lastRead, open: { read($0) }, add: { sheet = .add },
              importAccount: downloadUnread, online: { offline = false }
            )
            .navigationTitle("Marginalia").navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $destination) { choice in
              switch choice {
              case .dictionary: DeviceDictionary(open: { read($0, at: $1) })
              case .room: ReadingRoom(open: { read($0, at: $0.position) }, online: visit)
              case .feeds: FeedSources(online: visit)
              case .bible: BibleShelf(online: visit)
              case .settings: ReaderSettings(online: visit)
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
                    Button("Open web desk", systemImage: "safari") { visit(AccountReader.root) }
                    Button("Sync changes", systemImage: "arrow.triangle.2.circlepath") {
                      Task { await account.flush() }
                    }
                  } else {
                    Button("Sign in", systemImage: "person.crop.circle") { offline = false }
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
                  Button("Add link or text", systemImage: "plus") { sheet = .add }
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
                open: { read($0) }, downloads: { showDownloads = true }, online: visit,
                request: $libraryRequest)
            } else {
              DeskView(
                open: { read($0) },
                online: {
                  if account.owner == nil { offline = false } else { showDownloads = false }
                }, send: visit)
            }
          }
          .safeAreaInset(edge: .bottom) { listening }
        }
        Tab("Notes", systemImage: "pencil.line", value: Room.notes) {
          AccountNotes(open: { story, index in read(story, at: index) }, online: visit)
            .safeAreaInset(edge: .bottom) { listening }
        }
      }.tint(.primary)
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

  private func read(_ story: Story, at index: Int? = nil) {
    door.errand = nil
    if article?.id == story.id && player.story?.id == story.id {
      player.followRequest += 1
      return
    }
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

  private func download(listen: Bool) {
    guard !saving, let id = account.currentID else { return }
    saving = true
    saveError = nil
    Task {
      defer { saving = false }
      do {
        let part = OfflineCopies.part(id)
        let story = try await account.readArticle(part.article, unit: part.unit)
        guard account.currentID == id else { return }
        if listen {
          account.browser.pauseAllMediaPlayback(completionHandler: nil)
          player.start(story, at: story.audioPosition)
          read(story, at: story.audioPosition)
        } else {
          read(story)
        }
      } catch {
        saveError = error.localizedDescription
      }
    }
  }
}

struct LocalNotes: View {
  @Environment(Library.self) var library
  let open: (Story, Int) -> Void
  var body: some View {
    let marked = library.stories.filter {
      !$0.markedParagraphs.isEmpty || !$0.notes.isEmpty || $0.keptAnswers?.isEmpty == false
        || $0.reflection?.isEmpty == false
    }
    NavigationStack {
      PaperList(plain: true) {
        ForEach(marked) { story in
          Section(story.title) {
            ForEach(
              story.markedParagraphs.union(story.notes.keys).union(
                story.keptAnswers?.keys.map { $0 } ?? []
              )
              .sorted(), id: \.self
            ) { index in
              if story.paragraphs.indices.contains(index) {
                Button {
                  open(story, index)
                } label: {
                  VStack(alignment: .leading, spacing: 8) {
                    if let note = story.notes[index] {
                      Text(note).foregroundStyle(DeskColor.pencil)
                    }
                    Text(story.paragraphs[index]).font(.system(.body, design: .serif)).italic()
                      .lineLimit(3)
                    if let answer = story.keptAnswers?[index] {
                      Text("Marginalia · " + answer).font(.callout).foregroundStyle(.secondary)
                    }
                  }
                }.buttonStyle(.plain)
              }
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
