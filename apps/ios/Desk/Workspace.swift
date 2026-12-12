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
  @AppStorage("offlineDesk") private var offline = false
  @Environment(\.scenePhase) private var phase
  enum Room { case desk, library, notes }

  var body: some View {
    ZStack {
      if !offline || account.address != nil {
        connected.opacity(offline ? 0 : 1).allowsHitTesting(!offline).accessibilityHidden(offline)
      }
      if offline { downloaded }
    }
    .safeAreaInset(edge: .bottom) {
      if let story = player.story {
        PlayerBar(story: story) { read(story, at: player.index) }.padding(.horizontal).padding(
          .bottom, 5)
      }
    }
    .fullScreenCover(item: $article) { original in
      NavigationStack {
        Reader(story: binding(original), startAt: startAt)
          .id(original.id)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Back", systemImage: "chevron.backward") { article = nil }
            }
          }
          .safeAreaInset(edge: .bottom) {
            if let story = player.story {
              PlayerBar(story: story) { read(story, at: player.index) }.padding(.horizontal)
            }
          }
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
      if newValue == .active && account.failed && !offline {
        account.open(account.retryURL)
      }
    }
  }

  private var connected: some View {
    VStack(spacing: 0) {
      HStack(spacing: 16) {
        Button("On this device", systemImage: "arrow.down.circle") {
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
              importAccount: { sheet = .account }, online: { offline = false }
            )
            .navigationTitle("On this device").navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .topBarLeading) { Button("Account") { offline = false } }
              ToolbarItem(placement: .primaryAction) {
                Menu {
                  Button("Add link or text", systemImage: "plus") { sheet = .add }
                  Button("Download unread articles", systemImage: "arrow.down.circle") {
                    sheet = .account
                  }
                } label: {
                  Label("Add", systemImage: "plus")
                }
              }
            }
            .safeAreaInset(edge: .bottom) {
              if !library.pending.isEmpty {
                Button(
                  library.loading.isEmpty ? "Review waiting downloads" : "Downloading articles…"
                ) { tab = .library }.font(.subheadline)
              }
            }
          }
        }
        Tab("Library", systemImage: "books.vertical", value: Room.library) {
          DeskView(
            open: { read($0) }, online: { offline = false },
            send: { destination in
              account.open(destination)
              offline = false
            })
        }
        Tab("Notes", systemImage: "pencil.line", value: Room.notes) {
          LocalNotes { story, index in read(story, at: index) }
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
    if article?.id == story.id && player.story?.id == story.id {
      player.followRequest += 1
      return
    }
    lastRead = story.id.uuidString
    startAt = index
    article = library.stories.first { $0.id == story.id } ?? story
  }

  private func download(listen: Bool) {
    guard !saving, let id = account.currentID else { return }
    saving = true
    saveError = nil
    Task {
      defer { saving = false }
      do {
        let copy = try await account.snapshot()
        guard account.currentID == id else { return }
        try library.add(copy)
        guard
          let story = library.stories.first(where: { $0.remoteID == copy.remoteID })
            ?? library.stories.first(where: {
              copy.url != nil && $0.url?.secured == copy.url?.secured
            })
        else { throw ReaderError.empty }
        if listen {
          account.browser.pauseAllMediaPlayback(completionHandler: nil)
          player.start(story, at: story.audioPosition)
          read(story, at: story.audioPosition)
        } else {
          read(story)
        }
      } catch ReaderError.licensed { saveError = ReaderError.licensed.localizedDescription } catch {
        saveError = "Couldn’t save this article. Wait for the text to load and try again."
      }
    }
  }
}

struct LocalNotes: View {
  @Environment(Library.self) var library
  let open: (Story, Int) -> Void
  var body: some View {
    let marked = library.stories.filter {
      !$0.marks.isEmpty || !$0.notes.isEmpty || $0.keptAnswers?.isEmpty == false
        || $0.reflection?.isEmpty == false
    }
    NavigationStack {
      List(marked) { story in
        Section(story.title) {
          ForEach(
            story.marks.union(story.notes.keys).union(story.keptAnswers?.keys.map { $0 } ?? [])
              .sorted(), id: \.self
          ) { index in
            if story.paragraphs.indices.contains(index) {
              Button {
                open(story, index)
              } label: {
                VStack(alignment: .leading, spacing: 8) {
                  if let note = story.notes[index] { Text(note).foregroundStyle(.indigo) }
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
