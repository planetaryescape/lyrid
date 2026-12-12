import SwiftUI

@main struct Marginalia: App {
  @State private var library = Library()
  @State private var player = Narrator()
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      DeskView()
        .environment(library)
        .environment(player)
        .task {
          player.progress = { id, index in
            guard let i = library.stories.firstIndex(where: { $0.id == id }) else { return }
            library.stories[i].audioPosition = index
            library.save()
          }
          await library.receive()
        }
        .onChange(of: phase) { _, value in
          if value == .active { Task { await library.receive() } } else { library.save() }
        }
        .onChange(of: player.failure) { _, value in
          if let value {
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
  }
}

enum Shelf: String, CaseIterable {
  case unread = "To read"
  case saved = "Favorites"
  case notes = "Marked"
  case finished = "Finished"
}
enum Sheet: String, Identifiable {
  case add, account
  var id: String { rawValue }
}

struct DeskView: View {
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @State private var path = [UUID]()
  @State private var sheet: Sheet?
  @State private var shelf = Shelf.unread
  @State private var search = ""
  @State private var removal: Story?
  @AppStorage("lastRead") private var lastRead = ""

  var filtered: [Story] {
    var result = library.stories.filter { story in
      if !search.isEmpty {
        return ([story.title, story.source] + Array(story.notes.values) + story.paragraphs)
          .contains { $0.localizedStandardContains(search) }
      }
      switch shelf {
      case .unread: return !story.finished
      case .saved: return story.favorite
      case .notes: return !story.marks.isEmpty || !story.notes.isEmpty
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
    NavigationStack(path: $path) {
      List {
        if !library.pending.isEmpty {
          Section("Waiting for download") {
            ForEach(library.pending, id: \.self) { url in
              HStack {
                Link(url.host() ?? url.absoluteString, destination: url)
                Spacer()
                if library.loading.contains(url) {
                  ProgressView()
                } else {
                  Button("Retry") { Task { await library.fetch(url) } }.buttonStyle(.bordered)
                }
              }
              .swipeActions {
                Button("Remove", role: .destructive) {
                  do { try library.dismiss(url) } catch {
                    library.message = error.localizedDescription
                  }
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
        if filtered.isEmpty {
          ContentUnavailableView {
            Label(
              search.isEmpty
                ? (library.stories.isEmpty ? "A place to read" : "Nothing here yet") : "No matches",
              systemImage: "book.pages")
          } description: {
            Text(
              library.stories.isEmpty
                ? "Save a link from the share sheet, paste an article or bring in your unread list."
                : "Try another shelf or search your library.")
          } actions: {
            if library.stories.isEmpty {
              Button("Add an article") { sheet = .add }.buttonStyle(.glassProminent)
              Button("Import from Marginalia") { sheet = .account }.buttonStyle(.glass)
            }
          }.listRowSeparator(.hidden)
        }
        ForEach(filtered) { story in
          Button {
            path.append(story.id)
          } label: {
            StoryRow(story: story, resume: lastRead == story.id.uuidString && !story.finished)
          }
          .buttonStyle(.plain)
          .swipeActions(edge: .leading) {
            Button(story.favorite ? "Unfavorite" : "Favorite", systemImage: "heart.fill") {
              change(story) { $0.favorite.toggle() }
            }.tint(.pink)
          }
          .swipeActions {
            Button(
              story.finished ? "Read again" : "Finish",
              systemImage: story.finished ? "arrow.uturn.backward" : "checkmark"
            ) {
              change(story) { $0.finished.toggle() }
            }.tint(.indigo)
          }
          .contextMenu {
            Button("Listen", systemImage: "headphones") {
              player.start(story, at: story.audioPosition)
            }
            if let url = story.url { ShareLink(item: url) }
            Button("Delete offline copy", systemImage: "trash", role: .destructive) {
              removal = story
            }
          }
        }
      }
      .listStyle(.plain)
      .navigationTitle("Marginalia")
      .searchable(text: $search, prompt: "Articles, authors and notes")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Import unread articles", systemImage: "person.crop.circle") { sheet = .account }
        }
        ToolbarItem(placement: .primaryAction) {
          Button("Add article", systemImage: "plus") { sheet = .add }
        }
      }
      .navigationDestination(for: UUID.self) { id in
        if let original = library.stories.first(where: { $0.id == id }) {
          Reader(
            story: Binding(
              get: { library.stories.first(where: { $0.id == id }) ?? original },
              set: { value in
                if let index = library.stories.firstIndex(where: { $0.id == id }) {
                  library.stories[index] = value
                }
              })
          )
          .onAppear { lastRead = id.uuidString }
        }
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
      }
      .sheet(item: $sheet) { item in
        ImportView(account: item == .account)
      }
    }
    .safeAreaInset(edge: .bottom) {
      if let story = player.story {
        PlayerBar(story: story) {
          if path.last != story.id { path = [story.id] }
        }.padding(.horizontal).padding(.bottom, 5)
      }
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
  @State private var paste = false
  @State private var errorText = ""

  var body: some View {
    NavigationStack {
      Form {
        if account {
          Section {
            TextField("Email", text: $input).textContentType(.username).keyboardType(.emailAddress)
              .textInputAutocapitalization(.never)
            SecureField("Password", text: $password).textContentType(.password)
          } footer: {
            Text(
              "Copy up to 100 unread articles from reader.bhekani.com. Articles and notes stay on this device. Import again to add new articles."
            )
          }
        } else {
          Picker("Source", selection: $paste) {
            Text("Web link").tag(false)
            Text("Text").tag(true)
          }.pickerStyle(.segmented).onChange(of: paste) { input = "" }
          if paste {
            TextField("Title", text: $title)
            TextEditor(text: $input).frame(minHeight: 180)
          } else {
            TextField("https://", text: $input).keyboardType(.URL).textInputAutocapitalization(
              .never
            ).autocorrectionDisabled()
          }
        }
        if !errorText.isEmpty { Text(errorText).foregroundStyle(.red) }
        if library.busy { ProgressView("Downloading articles") }
      }
      .navigationTitle(account ? "Import unread" : "Add an article")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button(account ? "Import" : "Save") { Task { await submit() } }
            .disabled(
              input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || library.busy
                || account && password.isEmpty)
        }
      }
    }
  }

  func submit() async {
    do {
      let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
      if account {
        try await library.refresh(email: trimmed, password: password)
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
    } catch { errorText = error.localizedDescription }
  }
}
