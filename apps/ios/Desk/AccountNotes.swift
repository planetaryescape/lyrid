import SwiftUI

@MainActor protocol NotesSource: AnyObject {
  func query<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T
  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T
}

extension AccountReader: NotesSource {}

@MainActor @Observable final class Notebook {
  struct Note: Decodable, Equatable, Identifiable {
    let _id: String
    let articleId: String
    let selectedText: String
    var paragraphIndex: Int?
    let contentPlain: String
    let unitIndex: Int?
    let createdAt: Double
    let updatedAt: Double
    var id: String { _id }
    var shortened: Bool {
      contentPlain.unicodeScalars.count > 360 && contentPlain.hasSuffix("…")
    }
  }

  struct Mark: Decodable, Equatable, Identifiable {
    let _id: String
    let articleId: String
    let kind: String
    let color: String?
    let text: String
    let paragraphIndex: Int?
    let unitIndex: Int?
    let createdAt: Double
    var id: String { _id }
  }

  struct Answer: Decodable, Equatable, Identifiable {
    let _id: String
    let articleId: String
    let mode: String
    let selection: String
    let question: String?
    let paragraphIndex: Int?
    let unitIndex: Int?
    let preview: String
    let keptAt: Double?
    let updatedAt: Double
    let annotation: MarginKind?
    var id: String { _id }
    var kept: Double { keptAt ?? updatedAt }
    var label: String {
      if let annotation { return annotation.label }
      return switch mode {
      case "explain": "Explain"
      case "simplify": "Simplify"
      case "define": "Define"
      case "article": "Ask the article"
      default: "Ask"
      }
    }
  }

  struct NoteBody: Decodable { let contentPlain: String }

  struct Transcript: Decodable {
    struct Turn: Decodable {
      let role: String
      let content: String
    }
    let question: String?
    let turns: [Turn]
    let legacyOversized: Bool
  }

  struct Header: Decodable {
    struct Article: Decodable {
      let title: String
      let url: String
    }
    let articleId: String
    let article: Article?
  }

  struct Hit: Decodable, Identifiable {
    let kind: String
    let id: String
    let articleId: String
    let articleTitle: String
    let text: String
    let quote: String
    let paragraphIndex: Int?
    let unitIndex: Int?
    var place: Place {
      Place(
        article: articleId, quote: quote, paragraph: paragraphIndex, unit: unitIndex,
        note: kind == "note" ? id : nil)
    }
  }

  struct Page<Row: Decodable>: Decodable {
    let page: [Row]
    let isDone: Bool
    let continueCursor: String
  }

  struct Shelf<Row: Decodable> {
    var rows: [Row] = []
    var cursor: String?
    var pages = 0
    var done = false
  }

  enum Item: Identifiable, Equatable {
    case note(Note)
    case mark(Mark)
    case answer(Answer)

    var id: String {
      switch self {
      case .note(let note): note.id
      case .mark(let mark): mark.id
      case .answer(let answer): answer.id
      }
    }
    var rank: Int {
      switch self {
      case .note: 0
      case .mark: 1
      case .answer: 2
      }
    }
    var made: Double {
      switch self {
      case .note(let note): note.createdAt
      case .mark(let mark): mark.createdAt
      case .answer(let answer): answer.kept
      }
    }
    var text: String {
      switch self {
      case .note(let note): note.contentPlain + "\n" + note.selectedText
      case .mark(let mark): mark.text
      case .answer(let answer):
        [answer.question ?? "", answer.selection, answer.preview].joined(separator: "\n")
      }
    }
    var place: Place {
      switch self {
      case .note(let note):
        Place(
          article: note.articleId, quote: note.selectedText, paragraph: note.paragraphIndex,
          unit: note.unitIndex, note: note.id)
      case .mark(let mark):
        Place(
          article: mark.articleId, quote: mark.text, paragraph: mark.paragraphIndex,
          unit: mark.unitIndex)
      case .answer(let answer):
        Place(
          article: answer.articleId, quote: answer.selection, paragraph: answer.paragraphIndex,
          unit: answer.unitIndex, answer: answer.id)
      }
    }
  }

  struct Group: Identifiable, Equatable {
    let article: String
    var latest: Double
    var items: [Item]
    var id: String { article }
  }

  struct Place: Equatable {
    let article: String
    var quote = ""
    var paragraph: Int?
    var unit: Int?
    var note: String?
    var answer: String?

    var url: URL {
      let page = AccountReader.root.appending(path: "read").appending(path: article)
      var items = [URLQueryItem]()
      if let unit { items.append(URLQueryItem(name: "unit", value: String(unit))) }
      if !quote.isEmpty {
        items.append(URLQueryItem(name: "quote", value: quote))
        if let paragraph { items.append(URLQueryItem(name: "p", value: String(paragraph))) }
      }
      if let note { items.append(URLQueryItem(name: "note", value: note)) }
      if let answer { items.append(URLQueryItem(name: "answer", value: answer)) }
      guard !items.isEmpty, var parts = URLComponents(url: page, resolvingAgainstBaseURL: false)
      else { return page }
      parts.queryItems = items
      parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(
        of: "+", with: "%2B")
      return parts.url ?? page
    }

    func index(in story: Story) -> Int {
      let wanted = Self.packed(quote)
      guard !wanted.isEmpty else { return story.position }
      var starts = [Int]()
      var text = ""
      var length = 0
      for paragraph in story.paragraphs {
        let part = Self.packed(paragraph)
        starts.append(length)
        text += part
        length += part.utf16.count
      }
      let whole = text as NSString
      var matches = [Int]()
      var from = 0
      while from < whole.length {
        let found = whole.range(
          of: wanted, options: .caseInsensitive,
          range: NSRange(location: from, length: whole.length - from))
        guard found.location != NSNotFound else { break }
        if let index = starts.lastIndex(where: { $0 <= found.location }) { matches.append(index) }
        from = found.location + max(1, found.length)
      }
      guard let paragraph = story.native(paragraph) ?? paragraph else { return matches.first ?? story.position }
      return matches.min { abs($0 - paragraph) < abs($1 - paragraph) }
        ?? (story.paragraphs.indices.contains(paragraph) ? paragraph : story.position)
    }

    private static func packed(_ text: String) -> String {
      text.components(separatedBy: .whitespacesAndNewlines).joined()
    }
  }

  enum Failure: Equatable {
    case loading
    case more
    case deleting(Item)

    var message: String {
      switch self {
      case .loading: "Couldn’t load your notes."
      case .more: "Couldn’t load more notes."
      case .deleting(.answer): "Couldn’t delete the answer."
      case .deleting: "Couldn’t delete the note."
      }
    }
  }

  private(set) var notes = Shelf<Note>()
  private(set) var answers = Shelf<Answer>()
  private(set) var marks = Shelf<Mark>()
  private(set) var headers: [String: Header] = [:]
  private(set) var loaded = false
  private(set) var loading = false
  private(set) var loadingMore = false
  private(set) var failure: Failure?
  private(set) var trouble: String?
  private(set) var searched = ""
  private(set) var searchFailed = false
  private var hits: [Hit] = []
  private var removed = Set<String>()
  @ObservationIgnored private var turn = 0
  @ObservationIgnored private var latestSearch = ""
  @ObservationIgnored private let source: any NotesSource
  @ObservationIgnored var onMutate: (() -> Void)?

  init(source: any NotesSource) { self.source = source }

  var hasMore: Bool { loaded && !(notes.done && answers.done && marks.done) }

  var groups: [Group] {
    Self.group(
      notes: notes.rows.filter { !removed.contains($0.id) },
      answers: answers.rows.filter { !removed.contains($0.id) },
      marks: marks.rows)
  }

  static func group(notes: [Note], answers: [Answer], marks: [Mark]) -> [Group] {
    var groups = [String: Group]()
    func add(_ article: String, _ activity: Double, _ item: Item) {
      var group = groups[article] ?? Group(article: article, latest: 0, items: [])
      group.latest = max(group.latest, activity)
      group.items.append(item)
      groups[article] = group
    }
    for note in notes { add(note.articleId, note.updatedAt, .note(note)) }
    for mark in marks { add(mark.articleId, mark.createdAt, .mark(mark)) }
    for answer in answers { add(answer.articleId, answer.kept, .answer(answer)) }
    return groups.values.map { group in
      var sorted = group
      sorted.items.sort { ($0.rank, $0.made, $0.id) < ($1.rank, $1.made, $1.id) }
      return sorted
    }.sorted { ($0.latest, $0.article) > ($1.latest, $1.article) }
  }

  func groups(matching text: String) -> [Group] {
    let words = text.split(whereSeparator: \.isWhitespace)
    guard !words.isEmpty else { return groups }
    return groups.compactMap { group in
      let title = headers[group.article]?.article?.title ?? ""
      var found = group
      found.items = group.items.filter { item in
        let text = title + "\n" + item.text
        return words.allSatisfy { text.localizedStandardContains($0) }
      }
      return found.items.isEmpty ? nil : found
    }
  }

  func hits(for text: String, beyond shown: [Group]) -> [Hit] {
    guard searched == Self.trimmed(text) else { return [] }
    let known = Set(shown.flatMap { $0.items.map(\.id) }).union(removed)
    return hits.filter { !known.contains($0.id) }
  }

  func dropHits(in articles: Set<String>) {
    hits.removeAll { articles.contains($0.articleId) }
  }

  func refresh() async {
    turn += 1
    let mine = turn
    let depth = (notes: notes.pages, answers: answers.pages, marks: marks.pages)
    loading = true
    defer { if mine == turn { loading = false } }
    do {
      async let newNotes: Shelf<Note> = read(
        "userNotes:listPreviews", size: 25, pages: depth.notes)
      async let newAnswers: Shelf<Answer> = read(
        "companionThreads:listKeptPreviews", size: 25, pages: depth.answers)
      async let newMarks: Shelf<Mark> = read(
        "highlights:listMine", size: 50, pages: depth.marks)
      let fresh = try await (newNotes, newAnswers, newMarks)
      guard mine == turn else { return }
      notes = fresh.0
      answers = fresh.1
      marks = fresh.2
      loaded = true
      failure = nil
      try await name(groups.map(\.article))
    } catch {
      if mine == turn && !Self.cancelled(error) { fail(.loading, error) }
    }
  }

  func more() async {
    guard hasMore, !loading, !loadingMore else { return }
    let mine = turn
    let held = (notes: notes, answers: answers, marks: marks)
    loadingMore = true
    defer { loadingMore = false }
    do {
      async let newNotes = following(held.notes, "userNotes:listPreviews", size: 25)
      async let newAnswers = following(held.answers, "companionThreads:listKeptPreviews", size: 25)
      async let newMarks = following(held.marks, "highlights:listMine", size: 25)
      let next = try await (newNotes, newAnswers, newMarks)
      guard mine == turn else { return }
      notes = next.0
      answers = next.1
      marks = next.2
      failure = nil
      try await name(groups.map(\.article).filter { headers[$0] == nil })
    } catch {
      if mine == turn && !Self.cancelled(error) { fail(.more, error) }
    }
  }

  func delete(_ item: Item) async {
    do {
      switch item {
      case .note(let note):
        let _: String? = try await source.mutate("userNotes:remove", ["noteId": note.id])
      case .answer(let answer):
        let _: String? = try await source.mutate(
          "companionThreads:remove", ["threadId": answer.id])
      case .mark: return
      }
      removed.insert(item.id)
      onMutate?()
      if failure == .deleting(item) { failure = nil }
    } catch {
      fail(.deleting(item), error)
    }
  }

  private func fail(_ failure: Failure, _ error: Error) {
    self.failure = failure
    trouble = error.blocking(failure.message)
  }

  func retry() async {
    switch failure {
    case .loading: await refresh()
    case .more:
      if notes.done && answers.done && marks.done { await refresh() } else { await more() }
    case .deleting(let item): await delete(item)
    case nil: break
    }
  }

  func search(_ text: String) async {
    let wanted = Self.trimmed(text)
    latestSearch = wanted
    searchFailed = false
    guard wanted.count >= 2 else {
      hits = []
      searched = wanted
      return
    }
    do {
      let found: [Hit] = try await source.query("notesSearch:find", ["query": wanted])
      guard latestSearch == wanted else { return }
      hits = found
      searched = wanted
    } catch {
      if latestSearch == wanted && !Self.cancelled(error) { searchFailed = true }
    }
  }

  func settled(_ text: String) -> Bool { searched == Self.trimmed(text) }

  func body(of note: Note) async throws -> NoteBody? {
    try await source.query("userNotes:getBody", ["noteId": note.id])
  }

  func transcript(of answer: Answer) async throws -> Transcript? {
    try await source.query("companionThreads:getBody", ["threadId": answer.id])
  }

  private func read<Row: Decodable>(_ path: String, size: Int, pages: Int) async throws
    -> Shelf<Row>
  {
    var shelf = Shelf<Row>()
    repeat {
      shelf = try await following(shelf, path, size: size)
    } while !shelf.done && shelf.pages < pages
    return shelf
  }

  private func following<Row: Decodable>(_ shelf: Shelf<Row>, _ path: String, size: Int)
    async throws -> Shelf<Row>
  {
    guard !shelf.done else { return shelf }
    let cursor: Any = shelf.cursor ?? NSNull()
    let options: [String: Any] = ["numItems": size, "cursor": cursor]
    let page: Page<Row> = try await source.query(path, ["paginationOpts": options])
    return Shelf(
      rows: shelf.rows + page.page, cursor: page.continueCursor, pages: shelf.pages + 1,
      done: page.isDone)
  }

  private func name(_ articles: [String]) async throws {
    for start in stride(from: 0, to: articles.count, by: 8) {
      let ids = Array(articles[start..<min(start + 8, articles.count)])
      let rows: [Header] = try await source.query(
        "articleMetadata:headers", ["articleIds": ids])
      for row in rows { headers[row.articleId] = row }
    }
  }

  private static func trimmed(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func cancelled(_ error: Error) -> Bool {
    Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
  }
}

struct AccountNotes: View {
  @Environment(AccountReader.self) var account
  let open: (Story, Int, Notebook.Place?) -> Void
  let visit: (URL) -> Void

  var body: some View {
    if let owner = account.owner {
      AccountNotesDeck(account: account, owner: owner, open: open, visit: visit).id(owner)
    } else {
      LocalNotes(open: { open($0, $1, nil) })
    }
  }
}

private struct AccountNotesDeck: View {
  @AppStorage("notesList") private var list = false
  let account: AccountReader
  let owner: String
  let open: (Story, Int, Notebook.Place?) -> Void
  let visit: (URL) -> Void
  @State private var notebook: Notebook
  @State private var mapModel = IdeaMapModel(prefetchNeighbors: true)

  init(
    account: AccountReader, owner: String, open: @escaping (Story, Int, Notebook.Place?) -> Void,
    visit: @escaping (URL) -> Void
  ) {
    self.account = account
    self.owner = owner
    self.open = open
    self.visit = visit
    let map = IdeaMapModel(prefetchNeighbors: true)
    let book = Notebook(source: account)
    book.onMutate = { [weak map] in map?.markDirty() }
    _mapModel = State(initialValue: map)
    _notebook = State(initialValue: book)
  }

  var body: some View {
    NavigationStack {
      if list {
        Commonplace(
          account: account, owner: owner, notebook: notebook, open: open, visit: visit)
      } else {
        IdeaMap(open: { open($0, $1, nil) }, visit: visit, sharedModel: mapModel)
          .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
              Button("Notes list", systemImage: "list.bullet") { list = true }
            }
          }
      }
    }
    .onChange(of: account.deletedArticles) {
      mapModel.markDirty()
      notebook.dropHits(in: account.deletedArticles)
      Task {
        if list { await notebook.refresh() } else { await mapModel.revalidate(account) }
      }
    }
  }
}

private struct Commonplace: View {
  @AppStorage("notesList") private var list = false
  let account: AccountReader
  let owner: String
  let notebook: Notebook
  let open: (Story, Int, Notebook.Place?) -> Void
  let visit: (URL) -> Void
  @Environment(Library.self) private var library
  @State private var text = ""
  @State private var opening: Notebook.Place?
  @State private var stuck: (place: Notebook.Place, reason: String)?
  @State private var deleting: Notebook.Item?
  @State private var local = false
  @State private var chosen: (story: Story, index: Int)?
  @State private var cursor: String?
  @State private var expanded = Set<String>()
  @FocusState private var typing: Bool

  private var query: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  private var hasLocal: Bool {
    library.stories.contains {
      !$0.landmarks.isEmpty || !$0.keptThreads.isEmpty || $0.reflection?.isEmpty == false
    }
  }

  var body: some View {
    prompting
      .sheet(
        isPresented: $local,
        onDismiss: {
          if let chosen { open(chosen.story, chosen.index, nil) }
          chosen = nil
        },
        content: {
          LocalNotes { story, index in
            chosen = (story, index)
            local = false
          }
          .safeAreaInset(edge: .bottom) {
            Button("Done") { local = false }.buttonStyle(DeskButton()).padding(.bottom, 8)
          }
          .escape { local = false }
        })
  }

  private var page: some View {
    let groups = notebook.groups(matching: text)
    let hits = notebook.hits(for: text, beyond: groups)
    return PaperList(plain: true) {
      if let trouble = notebook.trouble, notebook.failure != nil, notebook.loaded {
        RetryRow(message: trouble) { Task { await notebook.retry() } }
      }
      ForEach(groups) { group in
        section(group)
      }
      if !hits.isEmpty {
        Section {
          Text("Also in your notes").font(.system(.title3, design: .serif))
            .accessibilityAddTraits(.isHeader).listRowSeparator(.hidden)
          ForEach(hits) { hit in found(hit).listCursor(cursor == hit.id) }
        }
      }
      if notebook.searchFailed {
        RetryRow(message: "Couldn’t search your older notes. Check your connection.") {
          Task { await notebook.search(text) }
        }
      }
      if notebook.hasMore {
        if !query.isEmpty && groups.isEmpty && hits.isEmpty && notebook.settled(text) {
          Text("No matches in the notes loaded so far.").font(.subheadline)
            .foregroundStyle(DeskColor.muted)
        }
        more
      }
    }
    .listStyle(.plain)
    .overlay { empty(groups.isEmpty && hits.isEmpty) }
    .navigationTitle("Notes")
    .searching($text, prompt: "Search your notes", focus: $typing)
    .listKeys(stops(groups, hits), at: $cursor, search: $typing) { _ in list = false }
    .refreshable { await notebook.refresh() }
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if hasLocal {
          Button("Notes on this device", systemImage: "iphone") { local = true }
        }
        Button("Map of ideas", systemImage: "point.3.connected.trianglepath.dotted") {
          list = false
        }
      }
    }
  }

  private func stops(_ groups: [Notebook.Group], _ hits: [Notebook.Hit]) -> [ListStop] {
    groups.flatMap { group -> [ListStop] in
      let readable = notebook.headers[group.article]?.article != nil
      let title = ListStop(id: Self.title(group)) { go(to: Notebook.Place(article: group.article)) }
      return (readable ? [title] : [])
        + group.items.compactMap { item in
          if case .answer = item { return ListStop(id: item.id) { unfold(item.id) } }
          return readable ? ListStop(id: item.id) { go(to: item.place) } : nil
        }
    } + hits.map { hit in ListStop(id: hit.id) { go(to: hit.place) } }
  }

  private static func title(_ group: Notebook.Group) -> String { "title:" + group.article }

  private func unfold(_ id: String) {
    if expanded.remove(id) == nil { expanded.insert(id) }
  }

  private var live: some View {
    page
      .task { await notebook.refresh() }
      .task(id: text) {
        if query.count >= 2 {
          guard (try? await Task.sleep(for: .milliseconds(150))) != nil else { return }
        }
        await notebook.search(text)
      }
      .environment(
        \.openURL,
        OpenURLAction { url in
          guard
            let target = URL(string: url.relativeString, relativeTo: AccountReader.root)?
              .absoluteURL, AccountReader.internalPage(target)
          else { return .systemAction }
          visit(target)
          return .handled
        }
      )
  }

  private var prompting: some View {
    live
      .question(
        "Couldn’t open this article",
        isPresented: Binding(get: { stuck != nil }, set: { if !$0 { stuck = nil } }),
        presenting: stuck
      ) { problem in
        Button("Try again") { go(to: problem.place) }
        Button("Cancel", role: .cancel) {}
      } message: { problem in
        Text(problem.reason)
      }
      .question(
        deleting?.rank == 2 ? "Delete this answer?" : "Delete this note?",
        isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
        presenting: deleting
      ) { item in
        Button("Delete", role: .destructive) { Task { await notebook.delete(item) } }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text("This deletes it from your account.")
      }
  }

  private func section(_ group: Notebook.Group) -> some View {
    let header = notebook.headers[group.article]
    let readable = header?.article != nil
    return Section {
      title(group, header: header).listCursor(cursor == Self.title(group))
        .listRowSeparator(.hidden).padding(.top, 12).id(Self.title(group))
      ForEach(group.items) { item in
        row(item, readable: readable).listCursor(cursor == item.id)
          .listRowSeparator(.hidden)
          .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if item.rank != 1 {
              Button("Delete", systemImage: "trash") { deleting = item }.tint(DeskColor.loud)
            }
          }
          .contextMenu {
            if item.rank != 1 {
              Button("Delete", systemImage: "trash", role: .destructive) { deleting = item }
            }
          }
      }
    }
  }

  private func title(_ group: Notebook.Group, header: Notebook.Header?) -> some View {
    let day = Date(timeIntervalSince1970: group.latest / 1000).formatted(
      .dateTime.month(.abbreviated).day())
    let source = header?.article.flatMap { URL(string: $0.url)?.host() }.map {
      $0.hasPrefix("www.") ? String($0.dropFirst(4)) : $0
    }
    return opens(header?.article == nil ? nil : Notebook.Place(article: group.article)) {
      VStack(alignment: .leading, spacing: 3) {
        if let header {
          Text(header.article?.title ?? "Article no longer in your library")
            .font(.system(.title3, design: .serif))
            .foregroundStyle(header.article == nil ? DeskColor.muted : DeskColor.ink)
        } else {
          Text("Loading article").font(.system(.title3, design: .serif))
            .redacted(reason: .placeholder)
        }
        Text([source, day].compactMap { $0 }.joined(separator: " · "))
          .font(.caption).foregroundStyle(DeskColor.muted)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .textCase(nil)
    .accessibilityAddTraits(.isHeader)
  }

  @ViewBuilder private func row(_ item: Notebook.Item, readable: Bool) -> some View {
    let place = readable ? item.place : nil
    switch item {
    case .note(let note):
      VStack(alignment: .leading, spacing: 6) {
        opens(place) { NoteText(note: note, text: note.contentPlain) }
        if note.shortened { WholeNote(note: note, notebook: notebook) }
        stamp(note.createdAt).padding(.leading, 12)
      }
    case .mark(let mark):
      opens(place) {
        VStack(alignment: .leading, spacing: 4) {
          MarkText(mark: mark)
          stamp(mark.createdAt, label: mark.kind == "underline" ? "Underline" : "Highlight")
        }
      }
    case .answer(let answer):
      KeptAnswer(
        answer: answer, notebook: notebook, expanded: expanded.contains(answer.id),
        unfold: { unfold(answer.id) }
      ) {
        if let place {
          opens(place) {
            Text(answer.selection.isEmpty ? "Open the article" : answer.selection)
              .font(.system(.subheadline, design: .serif)).italic().lineLimit(2)
          }
        } else if !answer.selection.isEmpty {
          Text(answer.selection).font(.system(.subheadline, design: .serif)).italic().lineLimit(2)
        }
      }
    }
  }

  private func found(_ hit: Notebook.Hit) -> some View {
    opens(hit.place) {
      VStack(alignment: .leading, spacing: 4) {
        Text(hit.text)
          .font(hit.kind == "note" ? .body : .system(.body, design: .serif)).lineLimit(3)
        Text((hit.kind == "note" ? "Note" : "Highlight") + " · " + hit.articleTitle)
          .font(.caption).foregroundStyle(DeskColor.muted).lineLimit(1)
      }
    }
  }

  private func stamp(_ time: Double, label: String? = nil) -> some View {
    let day = Date(timeIntervalSince1970: time / 1000).formatted(
      date: .abbreviated, time: .shortened)
    return Text([label, day].compactMap { $0 }.joined(separator: " · "))
      .font(.caption2).foregroundStyle(DeskColor.muted)
  }

  @ViewBuilder private func opens<Label: View>(
    _ place: Notebook.Place?, @ViewBuilder label: () -> Label
  ) -> some View {
    if let place {
      Button {
        go(to: place)
      } label: {
        HStack(alignment: .firstTextBaseline) {
          label()
          if opening == place {
            Spacer(minLength: 8)
            ProgressView().accessibilityLabel("Opening article")
          }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(opening != nil)
      .accessibilityHint(place.quote.isEmpty ? "Opens the article" : "Opens this passage")
    } else {
      label()
    }
  }

  private var more: some View {
    Button {
      Task { await notebook.more() }
    } label: {
      HStack(spacing: 8) {
        if notebook.loadingMore { ProgressView() }
        Text(notebook.loadingMore ? "Loading more notes" : "Show more")
      }
      .frame(maxWidth: .infinity, minHeight: 44)
    }
    .buttonStyle(.borderless)
    .disabled(notebook.loading || notebook.loadingMore)
    .listRowSeparator(.hidden)
  }

  @ViewBuilder private func empty(_ nothing: Bool) -> some View {
    if nothing {
      if !notebook.loaded {
        if let trouble = notebook.trouble, notebook.failure != nil {
          PaperBlank {
            Label("Your notes didn’t load", systemImage: "wifi.slash")
          } description: {
            Text(trouble)
          } actions: {
            Button("Try again") { Task { await notebook.refresh() } }.buttonStyle(DeskButton())
            if hasLocal {
              Button("Notes on this device") { local = true }.buttonStyle(DeskButton())
            }
          }
        } else {
          ProgressView("Loading notes")
        }
      } else if !query.isEmpty {
        if notebook.settled(text) && !notebook.hasMore {
          PaperBlank(search: query)
        }
      } else if !notebook.hasMore && notebook.failure == nil {
        PaperBlank(
          "No notes yet", systemImage: "pencil.line",
          description: Text("Highlight text while reading to create notes."))
      }
    }
  }

  private func go(to place: Notebook.Place) {
    guard opening == nil else { return }
    opening = place
    Task {
      defer { opening = nil }
      do {
        try await AccountCopy.open(
          place.article, unit: place.unit, signedIn: account.owner == owner,
          stories: library.stories,
          read: { try await account.readArticle($0, unit: $1) }
        ) { story in open(story, place.index(in: story), place) }
      } catch {
        stuck = (place, error.plain)
      }
    }
  }
}

private struct NoteText: View {
  let note: Notebook.Note
  let text: String

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if !note.selectedText.isEmpty {
        Text(note.selectedText).font(.system(.subheadline, design: .serif)).italic()
          .foregroundStyle(DeskColor.muted).lineLimit(2)
      }
      Text(text).font(.body).multilineTextAlignment(.leading)
        .padding(.leading, 12)
        .overlay(alignment: .leading) {
          Rectangle().fill(MarkColor.pen).frame(width: 2)
        }
        .accessibilityLabel("Your note: \(text)")
    }
  }
}

private struct WholeNote: View {
  let note: Notebook.Note
  let notebook: Notebook
  @State private var showing = false

  var body: some View {
    Button("Read the whole note") { showing = true }
      .font(.subheadline).buttonStyle(RoomyButton()).padding(.leading, 12)
      .sheet(isPresented: $showing) {
        NavigationStack {
          Fetched(gone: "This note is no longer available.") {
            try await notebook.body(of: note)
          } content: { body in
            ScrollView {
              NoteText(note: note, text: body.contentPlain).textSelection(.enabled)
                .frame(maxWidth: 660, alignment: .leading).padding()
                .frame(maxWidth: .infinity)
            }.onPaper()
          }
          .navigationTitle("Your note").navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { showing = false } }
          }
          .escape { showing = false }
        }
      }
  }
}

private struct MarkText: View {
  let mark: Notebook.Mark

  var body: some View {
    Group {
      if mark.kind == "underline" {
        Text(mark.text).underline(true, color: MarkColor.named(mark.color ?? "cobalt"))
      } else {
        Text(highlighted)
      }
    }
    .font(.system(.body, design: .serif)).multilineTextAlignment(.leading)
  }

  private var highlighted: AttributedString {
    var text = AttributedString(mark.text)
    text.swiftUI.backgroundColor = MarkColor.named(mark.color ?? "yellow")
    return text
  }
}

private struct KeptAnswer<Quote: View>: View {
  let answer: Notebook.Answer
  let notebook: Notebook
  let expanded: Bool
  let unfold: () -> Void
  @ViewBuilder let quote: Quote

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Button(action: unfold) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 2) {
            Text(
              (answer.annotation == nil ? "Lyrid’s answer · " : "Lyrid’s note · ")
                + answer.label
            ).font(.footnote)
            if !expanded, let subject {
              Text(subject).font(.caption).lineLimit(1)
            }
          }
          Spacer(minLength: 0)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(expanded ? "Expanded" : "Collapsed")
      if expanded {
        quote
        Fetched(gone: "This answer is no longer available.") {
          try await notebook.transcript(of: answer)
        } content: { body in
          conversation(body)
        }
      }
    }
    .foregroundStyle(DeskColor.muted)
  }

  private var subject: String? {
    if let question = answer.question, !question.isEmpty { return question }
    return answer.selection.isEmpty ? nil : answer.selection
  }

  private func conversation(_ body: Notebook.Transcript) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      if body.legacyOversized {
        Text(
          "This older conversation is larger than the current save limit. The complete saved conversation is shown."
        ).font(.caption)
      }
      if let question = body.question, !question.isEmpty { asked(question) }
      ForEach(body.turns.indices, id: \.self) { index in
        if body.turns[index].role == "user" {
          asked(body.turns[index].content)
        } else {
          Text(Self.formatted(body.turns[index].content))
            .font(.system(.callout, design: .serif)).textSelection(.enabled)
        }
      }
    }
  }

  private func asked(_ text: String) -> some View {
    Text(text).font(.callout.weight(.medium)).foregroundStyle(DeskColor.ink)
  }

  private static func formatted(_ text: String) -> AttributedString {
    let listed = text.replacingOccurrences(
      of: "(?m)^[ \\t]*[-*][ \\t]+", with: "•  ", options: .regularExpression)
    return
      (try? AttributedString(
        markdown: listed, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
  }
}

private struct Fetched<Value, Content: View>: View {
  let gone: String
  let fetch: () async throws -> Value?
  @ViewBuilder let content: (Value) -> Content
  @State private var value: Value?
  @State private var finished = false
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    Group {
      if let value {
        content(value)
      } else if failed {
        RetryRow(message: "Couldn’t load the full text. Check your connection.") { attempt += 1 }
          .padding(.horizontal, 4)
      } else if finished {
        Text(gone).font(.subheadline)
      } else {
        ProgressView().frame(maxWidth: .infinity, minHeight: 44)
      }
    }
    .task(id: attempt) {
      failed = false
      do {
        value = try await fetch()
        finished = true
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
  }
}

enum MarkColor {
  static var pen: Color { named("cobalt") }

  static func named(_ name: String) -> Color {
    switch name {
    case "green": pair(0x78C870, 0.4, 0x78C870, 0.26)
    case "blue": pair(0x6EA5F0, 0.38, 0x6EA5F0, 0.28)
    case "pink": pair(0xF082B4, 0.36, 0xF082B4, 0.26)
    case "purple": pair(0xAA82DC, 0.36, 0xAA82DC, 0.26)
    case "cobalt": pair(0x3B63D9, 1, 0x7D9CF5, 1)
    case "vermilion": pair(0xD1492B, 1, 0xEC7556, 1)
    case "forest": pair(0x2F7D47, 1, 0x62B07A, 1)
    case "graphite": pair(0x555555, 1, 0xB5B0AB, 1)
    default: pair(0xF6CD48, 0.45, 0xF6CD48, 0.26)
    }
  }

  private static func pair(_ paper: UInt32, _ light: CGFloat, _ night: UInt32, _ dark: CGFloat)
    -> Color
  {
    Color(
      uiColor: UIColor { traits in
        let late = traits.userInterfaceStyle == .dark
        let hex = late ? night : paper
        return UIColor(
          red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
          blue: CGFloat(hex & 0xFF) / 255, alpha: late ? dark : light)
      })
  }
}
