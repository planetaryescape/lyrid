import SwiftUI

struct BookRoute: Hashable {
  let id: String
  let title: String
}

struct AccountLibrary: View {
  @Environment(AccountReader.self) var account
  let open: (Story) -> Void
  let downloads: () -> Void
  let visit: (URL) -> Void
  let signIn: () -> Void
  @Binding var request: LibraryRequest?
  @State private var path: [BookRoute] = []
  @State private var lastOwner: String?
  @State private var asking = false
  @State private var answered: Story?

  var body: some View {
    NavigationStack(path: $path) {
      Group {
        if let owner = account.owner {
          AccountShelves(
            owner: owner, open: open, visit: visit, show: { path.append($0) }, request: $request
          ).id(owner)
        } else {
          PaperBlank {
            Label("Your library isn’t connected", systemImage: "books.vertical")
          } description: {
            Text("Sign in or reconnect to see your shelves. Your downloads are on this device.")
          } actions: {
            Button("Open downloads", action: downloads).buttonStyle(DeskButton(primary: true))
            Button("Sign in", action: signIn).buttonStyle(DeskButton())
          }
        }
      }
      .navigationTitle("Library").navigationBarTitleDisplayMode(.large)
      .toolbar {
        if account.owner != nil {
          ToolbarItem(placement: .topBarLeading) {
            Button("Ask your library", systemImage: "text.bubble") { asking = true }
          }
        }
        ToolbarItem(placement: .primaryAction) {
          Button("Downloads", systemImage: "arrow.down.circle", action: downloads)
        }
      }
      .navigationDestination(for: BookRoute.self) { book in
        BookChapters(articleID: book.id, title: book.title, open: open)
      }
    }
    .sheet(
      isPresented: $asking,
      onDismiss: {
        guard let story = answered, story.accountID == account.owner else { return }
        answered = nil
        open(story)
      }
    ) {
      LibraryAsk { story in
        answered = story
        asking = false
      }.id(account.owner)
    }
    .onChange(of: request) { if request != nil { path = [] } }
    .onChange(of: account.deletedArticles) { _, deleted in
      path.removeAll { deleted.contains($0.id) }
    }
    .onChange(of: account.owner, initial: true) { _, owner in
      if lastOwner != owner {
        path = []
        answered = nil
        asking = false
      }
      lastOwner = owner
    }
  }
}

private struct AccountShelves: View {
  @Environment(AccountReader.self) var account
  @Environment(Library.self) var library
  @Environment(\.openURL) private var openURL
  let owner: String
  let open: (Story) -> Void
  let visit: (URL) -> Void
  let show: (BookRoute) -> Void
  @Binding var request: LibraryRequest?
  @State private var shelf = AccountShelf.upNext
  @State private var lists = Dictionary(
    uniqueKeysWithValues: AccountShelf.allCases.map { ($0, ShelfList()) })
  @State private var counts = ShelfCounts()
  @State private var search = ""
  @State private var tagged = false
  @State private var attempt = 0
  @State private var opening = StoryOpening()
  @State private var passages = SavedPassages()
  @State private var editing: ShelfRow?
  @State private var archived: ShelfRow?
  @State private var archivedAt: Double?
  @State private var undoing = false
  @State private var undoError: String?
  @State private var cursor: String?
  @State private var found = [ShelfRow]()
  @FocusState private var typing: Bool

  private var term: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    let copies = OfflineCopies(library.stories)
    PaperList(plain: true) {
      if let archived {
        HStack {
          Text("Archived “\(archived.title)”").lineLimit(2).font(.subheadline)
          Spacer()
          Button("Undo") { undo(archived) }
          Button("Dismiss", systemImage: "xmark") {
            self.archived = nil
            undoError = nil
          }
          .labelStyle(.iconOnly)
        }.buttonStyle(.borderless).disabled(undoing)
        if let undoError { Text(undoError).font(.footnote).foregroundStyle(DeskColor.muted) }
      }
      if term.isEmpty {
        PaperMenu(title: "Shelf", titled: true, shown: counts.label(shelf), selection: $shelf) {
          ForEach(AccountShelf.allCases, id: \.self) { Text(counts.label($0)) }
        }.listRowSeparator(.hidden)
        if let list = lists[shelf] { contents(list, copies) }
        if shelf == .saved
          && (passages.loading || passages.failure != nil || !passages.items.isEmpty
            || passages.cursor != nil)
        {
          PassageShelf(owner: owner, passages: passages, cursor: cursor, visit: visit)
        }
      } else {
        Picker("Match", selection: $tagged) {
          Text("All matches").tag(false)
          Text("Exact topic").tag(true)
        }.pickerStyle(.segmented).listRowSeparator(.hidden)
        ShelfMatches(
          owner: owner, term: term, tagged: tagged, attempt: attempt, found: { found = $0 }
        ) { item in
          button(item, copies)
        }.id("\(tagged):\(term)")
      }
    }
    .listStyle(.plain)
    .searching($search, prompt: "Title, text or topic", focus: $typing)
    .listKeys(stops(copies), at: $cursor, search: $typing) { move in
      guard term.isEmpty else { return }
      cursor = nil
      shelf = shelf.turned(move)
    }
    .onChange(of: request, initial: true) { _, value in
      guard let value else { return }
      tagged = value.tagged
      search = value.text
      if let shelf = value.shelf { self.shelf = shelf }
      request = nil
    }
    .onChange(of: term) { if term.isEmpty { tagged = false } }
    .onChange(of: account.deletedArticles) { _, deleted in
      if archived.map({ deleted.contains($0.id) }) == true { archived = nil }
      refresh()
    }
    .sheet(item: $editing) { row in
      ShelfActions(owner: owner, row: row) { action, stamp in
        if action == .archive {
          archivedAt = stamp
          archived = stamp == nil ? nil : row
          undoError = nil
        } else if case .restore = action, archived?.id == row.id {
          archived = nil
          undoError = nil
        }
        refresh()
      }
    }
    .refreshable {
      if term.isEmpty { await Task { await reload() }.value } else { attempt += 1 }
    }
    .task(id: shelf) { await reload() }
    .onDisappear { opening.cancel() }
    .question(
      "Couldn’t open this here",
      isPresented: Binding(
        get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
    ) {
      if let id = opening.failedID {
        if let copy = copies.copy(of: id, unit: nil) {
          Button("Read download") { open(copy) }
        }
        let ordered =
          term.isEmpty
          ? [lists[shelf]?.rows.first(where: { $0.id == id }), found.first(where: { $0.id == id })]
          : [found.first(where: { $0.id == id }), lists[shelf]?.rows.first(where: { $0.id == id })]
        if let url = ordered.compactMap({ $0?.url }).compactMap(URL.init(string:))
          .first(where: \.isArticle)
        {
          Button("Open original") { openURL(url) }
        }
        if opening.retriable {
          Button("Try again") { opening.again() }
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(opening.failure ?? "")
    }
  }

  private func rows(_ list: ShelfList, _ copies: OfflineCopies) -> [ShelfRow] {
    shelf == .books ? copies.shelf(adding: list.rows, owner: owner) : list.rows
  }

  private func stops(_ copies: OfflineCopies) -> [ListStop] {
    guard !undoing else { return [] }
    let shown = term.isEmpty ? lists[shelf].map { rows($0, copies) } ?? [] : found
    let kept = term.isEmpty && shelf == .saved ? passages.items : []
    return shown.map { row in ListStop(id: row.id) { select(row) } }
      + kept.map { item in
        ListStop(id: item.id) {
          Task {
            await passages.act(item, removing: false, owner: owner, using: account, visit: visit)
          }
        }
      }
  }

  @ViewBuilder private func contents(_ list: ShelfList, _ copies: OfflineCopies) -> some View {
    let rows = rows(list, copies)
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
    } else if list.loaded && rows.isEmpty && list.failure == nil
      && (shelf != .saved
        || (passages.loaded && passages.items.isEmpty && passages.failure == nil && !passages.loading))
    {
      PaperBlank {
        Label("Nothing here yet", systemImage: "books.vertical")
      } description: {
        Text(shelf.empty)
      } actions: {
        if shelf == .upNext {
          Button("Manage sources") { visit(AccountReader.root.appending(path: "feeds")) }
            .buttonStyle(DeskButton())
        } else {
          Button("See what’s up next") { shelf = .upNext }.buttonStyle(DeskButton())
        }
      }.listRowSeparator(.hidden)
    }
    if shelf == .books && list.loaded {
      Text(
        "This shelf shows your five newest unfinished books and books with downloaded chapters. Search for a title to find another book."
      ).font(.footnote).foregroundStyle(DeskColor.muted).listRowSeparator(.hidden)
    }
  }

  private func button(_ row: ShelfRow, _ copies: OfflineCopies) -> some View {
    HStack {
      Button {
        select(row)
      } label: {
        AccountRow(
          row: row, availability: copies.availability(of: row), opening: opening.active == row.id)
      }.buttonStyle(.plain).listCursor(cursor == row.id)
      Button {
        editing = row
      } label: {
        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
      }.buttonStyle(.borderless).accessibilityLabel("Options for \(row.title)")
    }
    .contextMenu {
      Button("Manage on shelves", systemImage: "books.vertical") { editing = row }
    }
    .swipeActions(allowsFullSwipe: false) {
      Button("Manage", systemImage: "books.vertical") { editing = row }
      if term.isEmpty && shelf == .upNext && row.kind == .article {
        Button("Archive", systemImage: "archivebox") { archive(row) }.tint(DeskColor.track)
      }
    }
    .disabled(undoing)
  }

  private func refresh() {
    for key in AccountShelf.allCases where key != shelf { lists[key] = ShelfList() }
    attempt += 1
    Task { await reload() }
  }

  private func undo(_ row: ShelfRow) {
    guard !undoing else { return }
    Feedback.shared.tap()
    undoing = true
    Task {
      defer { undoing = false }
      do {
        try await ShelfAction.restore(reset: false).apply(
          row.id, owner: owner, account: account, library: library, expectedFinishedAt: archivedAt)
        archived = nil
        undoError = nil
        refresh()
      } catch {
        undoError = error.plain
        refresh()
      }
    }
  }

  private func archive(_ row: ShelfRow) {
    guard !undoing else { return }
    Feedback.shared.tap()
    undoing = true
    Task {
      defer { undoing = false }
      do {
        archivedAt = try await ShelfAction.archive.apply(
          row.id, owner: owner, account: account, library: library)
        archived = archivedAt == nil ? nil : row
        undoError = nil
        refresh()
      } catch { library.message = error.plain }
    }
  }

  private func reload() async {
    let shelf = shelf
    guard account.owner == owner else { return }
    async let articles: Void? = lists[shelf]?.reload {
      try await shelf.page(after: $0, from: account)
    }
    async let totals: Void = counts.load(account)
    if shelf == .saved { await passages.load(owner, from: account) }
    _ = await (articles, totals)
  }

  private func more() async {
    let shelf = shelf
    guard account.owner == owner else { return }
    await lists[shelf]?.more { try await shelf.page(after: $0, from: account) }
  }

  private func select(_ row: ShelfRow) {
    guard account.owner == owner else { return }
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
          Image(systemName: "chevron.forward").font(.footnote).foregroundStyle(DeskColor.muted)
            .accessibilityHidden(true)
        }
      }
      if let rating = row.rating, (1...5).contains(rating) {
        HStack(spacing: 2) {
          ForEach(1...5, id: \.self) { Image(systemName: $0 <= rating ? "star.fill" : "star") }
        }.font(.caption).foregroundStyle(DeskColor.muted)
          .accessibilityElement(children: .ignore).accessibilityLabel("Rated \(rating) of 5")
      }
      if !row.details.isEmpty {
        Text(row.details.joined(separator: " · ")).font(.subheadline).foregroundStyle(
          DeskColor.muted)
      }
      if let note = row.note, !note.isEmpty {
        Text("“\(note)”").font(.callout).foregroundStyle(DeskColor.muted).lineLimit(2)
      }
      if let availability {
        Label(availability, systemImage: "checkmark.circle").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
    }.padding(.vertical, 8).contentShape(Rectangle())
  }
}
