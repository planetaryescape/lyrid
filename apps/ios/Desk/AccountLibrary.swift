import SwiftUI

struct BookRoute: Hashable {
  let id: String
  let title: String
}

struct AccountLibrary: View {
  @Environment(AccountReader.self) var account
  let open: (Story) -> Void
  let downloads: () -> Void
  let online: (URL) -> Void
  @State private var path: [BookRoute] = []
  @State private var lastOwner: String?

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        if let owner = account.owner {
          AccountShelves(owner: owner, open: open, online: online) { path.append($0) }.id(owner)
        } else {
          ContentUnavailableView {
            Label("Your library isn’t connected", systemImage: "books.vertical")
          } description: {
            Text("Sign in or reconnect to see your shelves. Your downloads are on this device.")
          } actions: {
            Button("Open downloads", action: downloads).buttonStyle(.glassProminent)
            Button("Open account") { online(AccountReader.root) }.buttonStyle(.glass)
          }
        }
      }
      .navigationTitle("Library")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button("Downloads", systemImage: "arrow.down.circle", action: downloads)
        }
      }
      .navigationDestination(for: BookRoute.self) { book in
        BookChapters(articleID: book.id, title: book.title, open: open)
      }
    }
    .onChange(of: account.owner, initial: true) { _, owner in
      guard let owner else { return }
      if let lastOwner, lastOwner != owner { path = [] }
      lastOwner = owner
    }
  }
}

private struct AccountShelves: View {
  @Environment(AccountReader.self) var account
  @Environment(Library.self) var library
  let owner: String
  let open: (Story) -> Void
  let online: (URL) -> Void
  let show: (BookRoute) -> Void
  @State private var shelf = AccountShelf.upNext
  @State private var lists = Dictionary(
    uniqueKeysWithValues: AccountShelf.allCases.map { ($0, ShelfList()) })
  @State private var search = ""
  @State private var actionFailure: String?
  @State private var results: [ShelfRow] = []
  @State private var answered: String?
  @State private var searchFailure: String?
  @State private var attempt = 0
  @State private var opening = StoryOpening()

  private struct Request: Equatable {
    let term: String
    let attempt: Int
  }

  private var term: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let copies = OfflineCopies(library.stories)
    List {
      if term.isEmpty {
        Picker("Shelf", selection: $shelf) {
          ForEach(AccountShelf.allCases, id: \.self) { Text($0.rawValue) }
        }.pickerStyle(.menu).listRowSeparator(.hidden)
        if let list = lists[shelf] { contents(list, copies) }
      } else {
        matches(copies)
      }
    }
    .listStyle(.plain)
    .searchable(text: $search, prompt: "Titles and text")
    .alert(
      "Couldn’t update your library",
      isPresented: Binding(get: { actionFailure != nil }, set: { if !$0 { actionFailure = nil } })
    ) {
      Button("OK") { actionFailure = nil }
    } message: {
      Text(actionFailure ?? "")
    }
    .refreshable {
      if term.isEmpty {
        await Task { await reload() }.value
      } else {
        attempt += 1
      }
    }
    .task(id: shelf) {
      if lists[shelf]?.loaded == false { await reload() }
    }
    .task(id: Request(term: term, attempt: attempt)) { await find() }
    .onDisappear { opening.cancel() }
    .alert(
      "Couldn’t open this here",
      isPresented: Binding(
        get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
    ) {
      if let id = opening.failedID {
        if let copy = copies.copy(of: id, unit: nil) {
          Button("Read download") { open(copy) }
        }
        Button("Open in account") { online(AccountCopy.address(id)) }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(opening.failure ?? "")
    }
  }

  @ViewBuilder private func contents(_ list: ShelfList, _ copies: OfflineCopies) -> some View {
    let rows = shelf == .books ? copies.shelf(adding: list.rows, owner: owner) : list.rows
    if let failure = list.failure {
      RetryRow(message: failure) { Task { await reload() } }
    }
    ForEach(rows) { button($0, copies) }
    if list.cursor != nil {
      if let failure = list.pageFailure {
        RetryRow(message: failure) { Task { await more() } }
      } else {
        ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden)
          .task(id: list.reloading ? nil : list.cursor) { await more() }
      }
    }
    if !list.loaded && list.failure == nil {
      ProgressView("Loading \(shelf.rawValue)").frame(maxWidth: .infinity)
        .listRowSeparator(.hidden)
    } else if list.loaded && rows.isEmpty {
      ContentUnavailableView(
        "Nothing here yet", systemImage: "books.vertical", description: Text(shelf.empty)
      ).listRowSeparator(.hidden)
    }
    if shelf == .books && list.loaded {
      Text(
        "This shelf shows your five newest unfinished books and books with downloaded chapters. Search for a title to find another book."
      ).font(.footnote).foregroundStyle(.secondary).listRowSeparator(.hidden)
    }
  }

  @ViewBuilder private func matches(_ copies: OfflineCopies) -> some View {
    if term.count < 2 {
      Text("Enter at least two characters.").foregroundStyle(.secondary)
        .listRowSeparator(.hidden)
    } else if answered != term {
      ProgressView("Searching").frame(maxWidth: .infinity).listRowSeparator(.hidden)
    } else if let searchFailure {
      RetryRow(message: searchFailure) { attempt += 1 }
    } else {
      ForEach(results) { button($0, copies) }
      if results.isEmpty {
        ContentUnavailableView.search(text: term).listRowSeparator(.hidden)
      }
      Button("Search by topic in your account", systemImage: "magnifyingglass") {
        online(
          AccountReader.root.appending(path: "library").appending(queryItems: [
            URLQueryItem(name: "q", value: term)
          ]))
      }.listRowSeparator(.hidden)
    }
  }

  private func button(_ row: ShelfRow, _ copies: OfflineCopies) -> some View {
    Button {
      select(row)
    } label: {
      AccountRow(
        row: row, availability: copies.availability(of: row), opening: opening.active == row.id)
    }.buttonStyle(.plain)
      .contextMenu {
        Button("Open in account", systemImage: "book.pages") { online(AccountCopy.address(row.id)) }
        Button(
          shelf == .saved && term.isEmpty ? "Remove from Saved" : "Save for later",
          systemImage: "bookmark"
        ) {
          change(
            row,
            path: shelf == .saved && term.isEmpty ? "savedArticles:unsave" : "savedArticles:save")
        }
        Button(shelf == .loved && term.isEmpty ? "Remove from Loved" : "Love", systemImage: "heart")
        {
          change(
            row,
            path: shelf == .loved && term.isEmpty ? "lovedArticles:unlove" : "lovedArticles:love")
        }
        if term.isEmpty && shelf == .finished {
          Button("Mark unread", systemImage: "arrow.uturn.backward") {
            change(row, path: "articles:restore")
          }
        }
      }
  }

  private func change(_ row: ShelfRow, path: String) {
    Task {
      do {
        try await account.send(path, ["articleId": row.id])
        for i in library.stories.indices where library.stories[i].sync?.article == row.id {
          if path.hasPrefix("savedArticles:") {
            let saved = path == "savedArticles:save"
            library.stories[i].saved = saved
            library.stories[i].sync?.saved = saved
          } else if path.hasPrefix("lovedArticles:") {
            let loved = path == "lovedArticles:love"
            library.stories[i].favorite = loved
            library.stories[i].sync?.favorite = loved
          } else {
            library.stories[i].finished = false
            library.stories[i].sync?.finished = false
            library.stories[i].position = 0
            library.stories[i].sync?.position = 0
            library.stories[i].sync?.ignoreOldPlace = true
          }
        }
        library.save()
        for key in AccountShelf.allCases where key != shelf { lists[key] = ShelfList() }
        await reload()
      } catch { actionFailure = error.localizedDescription }
    }
  }

  private func reload() async {
    let shelf = shelf
    await lists[shelf]?.reload { try await shelf.page(after: $0, from: account) }
  }

  private func more() async {
    let shelf = shelf
    await lists[shelf]?.more { try await shelf.page(after: $0, from: account) }
  }

  private func find() async {
    let wanted = term
    answered = nil
    searchFailure = nil
    guard wanted.count >= 2 else {
      results = []
      return
    }
    do {
      try await Task.sleep(for: .milliseconds(300))
      async let text: [SearchEntry] = entries("titleSearch:matchText", wanted)
      let titles = try await entries("titleSearch:matchTitles", wanted)
      let found = titles + (try await text)
      try Task.checkCancellation()
      results = ShelfList.unique(found.map(\.row))
    } catch {
      guard !Task.isCancelled else { return }
      results = []
      searchFailure = error.localizedDescription
    }
    answered = wanted
  }

  private func entries(_ path: String, _ term: String) async throws -> [SearchEntry] {
    try await account.query(path, ["query": term])
  }

  private func select(_ row: ShelfRow) {
    let downloaded = !OfflineCopies(library.stories).chapters(of: row.id).isEmpty
    if row.kind == .book || downloaded {
      opening.cancel()
      show(BookRoute(id: row.id, title: row.title))
      return
    }
    opening.begin(row.id) {
      if row.kind == .unknown,
        OfflineCopies(library.stories).copy(of: row.id, unit: nil) == nil
      {
        let lookup: BookLookup = try await account.query("books:get", ["articleId": row.id])
        try Task.checkCancellation()
        if lookup.book != nil {
          show(BookRoute(id: row.id, title: row.title))
          return
        }
      }
      try await AccountCopy.open(
        row.id, signedIn: account.owner != nil, stories: library.stories,
        read: { try await account.readArticle($0, unit: $1) }, show: open)
    }
  }
}

private struct AccountRow: View {
  let row: ShelfRow
  let availability: String?
  let opening: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(row.title).font(.system(.title3, design: .serif, weight: .semibold))
        Spacer()
        if opening {
          ProgressView().accessibilityLabel("Opening")
        } else if row.kind == .book {
          Image(systemName: "chevron.forward").font(.footnote).foregroundStyle(.tertiary)
            .accessibilityHidden(true)
        }
      }
      if let rating = row.rating, (1...5).contains(rating) {
        HStack(spacing: 2) {
          ForEach(1...5, id: \.self) { Image(systemName: $0 <= rating ? "star.fill" : "star") }
        }.font(.caption).foregroundStyle(.secondary)
          .accessibilityElement(children: .ignore).accessibilityLabel("Rated \(rating) of 5")
      }
      if !row.details.isEmpty {
        Text(row.details.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
      }
      if let note = row.note, !note.isEmpty {
        Text("“\(note)”").font(.callout).foregroundStyle(.secondary).lineLimit(2)
      }
      if let availability {
        Label(availability, systemImage: "checkmark.circle").font(.footnote)
          .foregroundStyle(.secondary)
      }
    }.padding(.vertical, 8).contentShape(Rectangle())
  }
}
