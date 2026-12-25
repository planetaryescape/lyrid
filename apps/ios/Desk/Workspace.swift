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
  @SceneStorage("openArticleID") private var openArticleID = ""
  @SceneStorage("openArticleParagraph") private var openArticleParagraph = -1
  @State private var restoredScene = false
  @State private var signingIn = false
  @State private var afterSignIn: (() -> Void)?
  @State private var opening = StoryOpening()
  @State private var wanted: Notebook.Place?
  @State private var showDownloads = false
  @State private var unlocking = false
  @State private var showingKeys = false
  @State private var reviewing = false
  @Environment(\.scenePhase) private var phase
  @Environment(\.verticalSizeClass) private var vertical
  @Environment(\.openURL) private var openURL
  @State private var choosingPDF = false
  @State private var libraryRequest: LibraryRequest?
  @State private var destination: Destination?
  @State private var book: BookUpload?
  @State private var offered: IncomingPDF?
  @State private var afterBook: Story?
  @State private var look = DeskLook.shared
  @State private var celebration = PageCelebration()
  private let door = DeskDoor.shared
  enum Destination: Hashable {
    case room, feeds, settings, bible, dictionary, readers, setup, display, help
  }
  enum Room { case desk, library, notes }

  private var entrance: some View {
    ZStack {
      AccountConnection(reader: account).id(ObjectIdentifier(account.browser))
        .opacity(0).allowsHitTesting(false)
        .accessibilityHidden(true)
      desk
    }
    .documentImporter(isPresented: $choosingPDF, offered: $offered, arrive: arrive, add: upload)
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
        },
        choose: {
          book = nil
          choosingPDF = true
        })
    }
    .overlay { progress }
    .onChange(of: library.stories.map(\.id)) {
      if arriving { answer(door.errand) }
      restoreOpenArticleIfNeeded()
    }
    .onChange(of: library.failures) { if arriving { answer(door.errand) } }
  }

  @ViewBuilder private var progress: some View {
    if library.importingPDF || arriving || opening.active != nil {
      VStack(spacing: 6) {
        ProgressView(library.importingPDF ? "Reading PDF" : "Opening")
        if opening.active != nil {
          Button("Cancel") { opening.cancel() }.buttonStyle(DeskLink())
        }
      }
      .font(.system(.body, design: .serif)).foregroundStyle(DeskColor.ink)
      .padding(20).background(DeskColor.surface, in: .rect(cornerRadius: 10))
      .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
    }
  }

  private func opens(_ content: some View, when showing: Bool) -> some View {
    content
      .question(
        "Couldn’t open this \(opening.subject)",
        isPresented: Binding(
          get: { showing && opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
      ) {
        if WayOn(opening.failure ?? "") == .signIn {
          Button("Sign in") { signIn { opening.again() } }
        } else if opening.retriable {
          Button("Try again") { opening.again() }
        }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(opening.failure ?? "")
      }
      .sheet(
        isPresented: Binding(
          get: { showing && signingIn }, set: { if !$0 { signingIn = false } }),
        onDismiss: {
          let next = afterSignIn
          afterSignIn = nil
          if account.owner != nil { next?() }
        }
      ) { SignIn() }
  }

  @ViewBuilder private var listening: some View {
    if let story = player.story {
      PlayerBar(story: story) { read(story, at: player.index) }
        .padding(.horizontal).padding(.top, 8).padding(.bottom, 5)
        .frame(maxWidth: .infinity)
        .background(DeskColor.page.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(DeskColor.rule).frame(height: 1) }
    }
  }

  var body: some View {
    opens(covered, when: article == nil)
      .question("Your changes haven’t synced", isPresented: $reviewing) {
        Button("Try again") { Task { await account.flush() } }
        Button("Not now", role: .cancel) {}
      } message: {
        Text(account.syncIssue ?? "They’re safe on this device.")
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
      .onChange(of: library.sharedPDF, initial: true) { _, pdf in
        guard let pdf, let story = library.stories.first(where: { $0.id == pdf.id }) else { return }
        library.sharedPDF = nil
        offer(.shared(pdf, title: story.title))
      }
      .onAppear {
        account.library = library
        Task { await account.removeDeletedDownloads() }
        if let owner = account.owner { library.activate(owner) }
        #if DEBUG
          Rehearsal.current?.begin(account)
          if let file = Rehearsal.current?.arrival { arrive(file) }
        #endif
        account.reconnect()
        library.onSave = { [weak account = account] in account?.queueSync() }
        library.onDelete = { [weak account = account] story in
          guard story.accountID != nil, story.accountID == account?.offlineOwner else { return }
          account?.offline.decline(story.remoteID)
        }
        account.offline.watch()
        restoreOpenArticleIfNeeded()
      }
      .onChange(of: article?.id) { _, id in
        if let id {
          openArticleID = id.uuidString
          if let current = library.stories.first(where: { $0.id == id }) {
            openArticleParagraph = current.position
          }
        } else if restoredScene || !openArticleID.isEmpty {
          openArticleID = ""
          openArticleParagraph = -1
        }
      }
      .onChange(of: library.activeAccount) { old, key in
        if let old, old != key {
          let dismissed = article?.accountID != nil
          if player.story?.accountID != nil { player.stop() }
          if dismissed { article = nil }
          tab = .desk
          ReaderDiagnostics.shared.recordAccountReset(
            dismissedReader: dismissed, signedOut: key == nil)
        }
        answer(door.errand)
        restoreOpenArticleIfNeeded()
      }
      .onChange(of: account.owner) { previous, _ in
        guard previous != nil, account.owner != nil || account.offlineOwner == nil else { return }
        destination = nil
        showDownloads = false
      }
      .onChange(of: library.loadFailure) { answer(door.errand) }
      .onChange(of: Set([article?.id, player.story?.id].compactMap(\.self)), initial: true) {
        library.reading = $1
      }
      .fullScreenCover(item: $article) { original in
        opens(
          NavigationStack {
            Reader(
              original: original, startAt: startAt, focusing: focusing,
              changeChapter: { read($0) },
              visit: visit, turn: turn,
              onPositionSaved: { if openArticleParagraph != $0 { openArticleParagraph = $0 } }
            )
            .id("\(original.id)\(visits)")
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button("Back", systemImage: "chevron.backward") { article = nil }
              }
            }
            .safeAreaInset(edge: .bottom) {
              VStack(spacing: 0) {
                if account.owner == nil, original.accountID != nil {
                  if library.loadFailure != nil {
                    bar(
                      "Your downloads won’t open, so new notes last only while Lyrid stays open. Connect to your account to keep them."
                    )
                  } else if account.signedOut {
                    bar("You’re signed out. Your notes stay on this device until you sign in.")
                  }
                }
                listening
              }
            }
          }
          .edgeSwipeBack(enabled: UIDevice.current.userInterfaceIdiom == .phone) {
            article = nil
          }
          .presentationBackground(.clear)
          .keys(rooms).overlay { progress }, when: true
        )
        .celebrates(celebration).notices()
      }
      .notices(when: article == nil)
      .celebrates(celebration, when: article == nil)
      .task(id: "\(account.owner ?? "")-\(phase == .active)-\(article != nil)") {
        guard phase == .active else { return }
        await celebration.follow(account, every: .seconds(article == nil ? 60 : 30))
      }
      .sheet(isPresented: $adding) { ImportView() }
      .onChange(of: phase) { _, newValue in
        if newValue == .active {
          account.reconnect()
          account.queueSync()
        } else if newValue == .background {
          account.offline.active = false
          account.offline.stop()
        }
      }
      .task(id: "\(account.owner ?? "")-\(phase == .active)") {
        guard phase == .active, account.owner != nil,
          (try? await Task.sleep(for: .milliseconds(600))) != nil
        else { return }
        account.offline.active = true
        account.offline.sync()
      }
  }

  private func bar(_ words: String) -> some View {
    HStack {
      Text(words)
        .font(.footnote).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 12)
      SignInButton().buttonStyle(DeskLink())
    }
    .padding(.horizontal, 20).padding(.vertical, 8)
    .background(DeskColor.surface).foregroundStyle(DeskColor.ink)
  }

  private func arrive(_ url: URL) {
    if !url.isFileURL {
      if let errand = DeskErrand(url) {
        door.errand = errand
      } else {
        library.message = "This link doesn’t open anything in Lyrid."
      }
    } else if BookUpload.isBook(url) {
      article = nil
      adding = false
      signingIn = false
      book = BookUpload(file: url)
    } else {
      offer(.file(url))
    }
  }

  private func offer(_ pdf: IncomingPDF) {
    if account.signedIn {
      article = nil
      adding = false
      signingIn = false
    }
    offered = pdf
  }

  private func upload(_ pdf: IncomingPDF) {
    switch pdf {
    case .file(let url):
      let upload = BookUpload(file: url)
      book = upload
      upload.start(with: account)
    case .shared(let shared, _): adopt(shared)
    }
  }

  private func adopt(_ pdf: SharedPDF) {
    wanted = nil
    opening.begin(pdf.id.uuidString) {
      do { read(try await account.adopt(pdf)) } catch let error where !Task.isCancelled {
        library.message =
          "\(unsaved(error)) The PDF is still in Downloads. If it is long, use Open PDF or EPUB."
      }
    }
  }

  private func keepText(_ story: Story) {
    guard account.owner != nil else {
      signIn { keepText(story) }
      return
    }
    wanted = nil
    opening.begin(story.id.uuidString) {
      do {
        _ = try await account.adopt(SharedPDF(id: story.id, fresh: false))
        library.message = "Saved to your account."
      } catch let error where !Task.isCancelled { library.message = unsaved(error) }
    }
  }

  private func unsaved(_ error: Error) -> String {
    error.told("Your account didn’t save this. Check your connection and try again.")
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
    guard let errand else { return }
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
    case .locked:
      home()
      if account.failed || account.signedOut { unlockDownloads() }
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

  private func keepUnread() {
    guard account.owner != nil else {
      signIn(keepUnread)
      return
    }
    Task {
      if account.offline.on {
        account.offline.sync(manual: true)
      } else {
        await account.offline.turn(true)
      }
      library.message =
        account.offline.syncing
        ? "Your unread articles and books are downloading. Downloads shows how far it is."
        : account.offline.activity
          ?? "Your library didn’t start downloading. Try again in Downloads."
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
    case .studyHelp: show(.desk, .help)
    case .web: openURL(url)
    case .time(let minutes): door.errand = .time(minutes)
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
    opening.begin(reference, of: "passage") {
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

  private var desk: some View {
    Group {
      TabView(selection: $tab) {
        Tab("Desk", systemImage: "book", value: Room.desk) {
          NavigationStack {
            OfflineDesk(
              lastRead: lastRead, open: { read($0) }, add: { adding = true },
              importAccount: keepUnread, signIn: { signIn() }, visit: visit,
              choose: { choosingPDF = true }, unlock: unlockDownloads, receive: arrive,
              keyed: clear && tab == .desk && destination == nil
            )
            .navigationTitle("Lyrid").navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $destination) { choice in
              switch choice {
              case .dictionary: DeviceDictionary(open: { read($0, at: $1) }, visit: visit)
              case .room:
                ReadingRoom(
                  open: { read($0, at: $0.position) }, visit: visit)
              case .feeds: FeedSources()
              case .bible: BibleShelf(visit: visit)
              case .settings: ReaderSettings()
              case .readers: ReaderAccessView()
              case .setup: OwnerSetup()
              case .help: DeepStudyHelp()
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
                      Task { await sync() }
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
                } label: {
                  Label("Add", systemImage: "plus")
                }
              }
            }
            .safeAreaInset(edge: .bottom) {
              if account.owner == nil, library.activeAccount == nil, account.offlineOwner != nil,
                !library.stories.isEmpty
              {
                Button(action: unlockDownloads) {
                  if unlocking {
                    HStack(spacing: 8) {
                      ProgressView()
                      Text("Unlocking offline downloads…")
                    }
                  } else {
                    Label("Unlock offline downloads", systemImage: "lock.open")
                  }
                }
                .disabled(unlocking).font(.subheadline)
              } else if account.owner != nil, account.syncIssue != nil {
                Button("Some changes haven’t synced. Review") { reviewing = true }
                  .buttonStyle(DeskLink())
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
                open: { read($0) }, downloads: { showDownloads = true }, visit: visit,
                signIn: { signIn() },
                request: $libraryRequest)
            } else {
              DeskView(
                open: { read($0) },
                showLibrary: {
                  if account.owner == nil { signIn() } else { showDownloads = false }
                }, importAccount: keepUnread, keep: keep, keepText: keepText,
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
        .keys(rooms + KeyAction.help { showingKeys = true }, when: clear)
        .environment(\.listKeys, clear)
        .sheet(isPresented: $showingKeys) { KeySheet() }
        .tabBarMinimizeBehavior(vertical == .compact ? .onScrollDown : .automatic)
    }
  }

  private func sync() async {
    await account.flush()
    guard account.syncIssue == nil else { return }
    let waiting = library.stories.contains {
      $0.accountID == account.owner && $0.sync?.pending($0) == true
    }
    library.message = waiting ? "Still syncing your changes." : "Everything is synced."
  }

  private var clear: Bool {
    article == nil && book == nil && offered == nil && !adding && !signingIn && !showingKeys
      && !reviewing
  }

  private var rooms: [KeyAction] {
    let go = { (room: Room, place: Destination?) in
      article = nil
      destination = place
      tab = room
    }
    return [
      KeyAction("Desk", "1", .command) { go(.desk, nil) },
      KeyAction("Library", "2", .command) {
        showDownloads = false
        go(.library, nil)
      },
      KeyAction("Notes", "3", .command) { go(.notes, nil) },
      KeyAction("Reading room", "4", .command) {
        guard account.owner != nil else { return signIn { go(.desk, .room) } }
        go(.desk, .room)
      },
    ]
  }

  private func restoreOpenArticleIfNeeded() {
    guard !restoredScene, article == nil, door.errand == nil else { return }
    guard !openArticleID.isEmpty, let uuid = UUID(uuidString: openArticleID) else {
      restoredScene = true
      return
    }
    if let story = library.stories.first(where: { $0.id == uuid }) {
      restoredScene = true
      let target = openArticleParagraph >= 0 ? openArticleParagraph : story.position
      ReaderDiagnostics.shared.recordSceneRestored(
        paragraphIndex: target, paragraphCount: story.paragraphs.count)
      read(story, at: target)
      return
    }
    // Wait if an account session is still reconnecting to activate its downloads.
    if library.activeAccount == nil && account.offlineOwner != nil && !account.signedOut {
      return
    }
    restoredScene = true
    openArticleID = ""
    openArticleParagraph = -1
  }

  private func read(_ story: Story, at index: Int? = nil, focusing place: Notebook.Place? = nil) {
    door.errand = nil
    restoredScene = true
    if place == nil && article?.id == story.id && player.story?.id == story.id {
      player.followRequest += 1
      return
    }
    if article?.id == story.id { visits += 1 }
    focusing = place
    lastRead = story.id.uuidString
    openArticleID = story.id.uuidString
    openArticleParagraph = index ?? story.position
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
          if !(error is CancellationError) { account.syncIssue = error.plain }
        }
      }
    }
  }
}

struct LocalNotes: View {
  @Environment(Library.self) var library
  @Environment(AccountReader.self) private var account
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
                      Text(note).font(.callout).foregroundStyle(DeskColor.ink)
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) {
                          Rectangle().fill(MarkColor.pen).frame(width: 2)
                        }
                    }
                    ForEach(story.accountNotes(at: index), id: \._id) {
                      Text($0.contentPlain).font(.callout).foregroundStyle(DeskColor.ink)
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) {
                          Rectangle().fill(MarkColor.pen).frame(width: 2)
                        }
                    }
                    Text(story.paragraphs[index]).font(.system(.body, design: .serif)).italic()
                      .lineLimit(3)
                    ForEach(story.threads(at: index).filter(\.kept)) {
                      Text("Lyrid · " + $0.preview).font(.callout)
                        .foregroundStyle(DeskColor.muted)
                    }
                    if let answer = story.keptAnswers?[index] {
                      Text("Lyrid · " + AnswerText.plain(answer)).font(.callout)
                        .foregroundStyle(DeskColor.muted)
                    }
                  }
                }.buttonStyle(.plain)
              }
            }
            ForEach(story.keptThreads.filter { $0.paragraph == nil }) { thread in
              Button {
                open(story, 0)
              } label: {
                Text("Lyrid · " + thread.preview).font(.callout)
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
            PaperBlank {
              Label("No notes yet", systemImage: "pencil.line")
            } description: {
              Text("Open an article and tap a paragraph to write beside it.")
            } actions: {
              if account.owner == nil {
                SignInButton(title: "Sign in to see your notes").buttonStyle(DeskButton())
              }
            }
          }
        }
    }
  }
}
