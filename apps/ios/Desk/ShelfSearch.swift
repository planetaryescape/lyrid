import SwiftUI

struct LibraryRequest: Equatable {
  var text = ""
  var tagged = false
  var shelf: AccountShelf?

  private static let shelves: [String: AccountShelf] = [
    "saved": .saved, "loved": .loved, "finished": .finished,
  ]

  init?(_ url: URL) {
    guard url.scheme == AccountReader.root.scheme, url.host == AccountReader.root.host,
      url.port == nil || url.port == 443
    else { return nil }
    if url.path == "/saved" {
      shelf = .saved
      return
    }
    guard url.path == "/library",
      let items = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems
    else { return nil }
    for key in ["q", "topic"] {
      if let value = items.first(where: { $0.name == key })?.value?
        .trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty
      {
        text = value
        tagged = key == "topic"
        return
      }
    }
    shelf = items.first { $0.name == "shelf" }?.value.flatMap { Self.shelves[$0] }
    if shelf == nil { return nil }
  }
}

struct TaggedEntry: Decodable {
  let _id: String
  let title: String
  let url: String
  let uploaded: Bool
  let minutes: Double?
  let reading, finished, annotating: Bool

  var row: ShelfRow {
    let source = uploaded ? "PDF" : URL(string: url)?.host()
    return ShelfRow(
      id: _id, title: title,
      details: [
        source, ShelfRow.length(minutes), reading ? "Reading" : nil,
        finished ? "Finished" : nil, annotating ? "Annotating" : nil,
      ].compactMap { $0 },
      kind: ShelfRow.kind(url: url),
      url: url)
  }

  @MainActor static func page(_ topic: String, after cursor: String?, from account: AccountReader)
    async throws -> ShelfPage
  {
    var args = AccountShelf.options(12, after: cursor)
    args["topic"] = topic
    let page: PagedEntries<Self> = try await account.query("tags:articlesForTopic", args)
    return page.rows(\.row)
  }
}

@MainActor @Observable final class ShelfSearch {
  private struct Matches: Decodable {
    let matches: [SearchEntry]
    let more: Bool
  }

  private(set) var rows = [ShelfRow]()
  private(set) var partial = false
  private(set) var failed = false
  private(set) var searching = true
  @ObservationIgnored private var generation = 0

  static func merged(_ entries: [SearchEntry]) -> [ShelfRow] {
    var ids = Set<String>()
    var urls = Set<String>()
    return entries.compactMap { item in
      guard ids.insert(item.articleId).inserted else { return nil }
      if let url = item.url, !url.isEmpty, !urls.insert(url).inserted { return nil }
      return item.row
    }
  }

  func find(_ term: String, owner: String, from account: AccountReader) async {
    generation += 1
    let current = generation
    partial = false
    failed = false
    searching = true
    defer { if current == generation { searching = false } }
    guard account.owner == owner else { return }
    let args = ["query": term]
    async let titles: [SearchEntry]? = try? account.query("titleSearch:matchTitles", args)
    async let text: [SearchEntry]? = try? account.query("titleSearch:matchText", args)
    let exact = account.deviceAnswers
    async let topics: Matches? =
      exact ? nil : try? account.invoke("action", "library:find", ["question": term])
    let (byTitle, byText) = await (titles, text)
    let quick = (byTitle ?? []) + (byText ?? [])
    guard current == generation, account.owner == owner, !Task.isCancelled else { return }
    rows = Self.merged(quick)
    let found = await topics
    guard current == generation, account.owner == owner, !Task.isCancelled else { return }
    failed = (!exact && found == nil) || byTitle == nil || byText == nil
    partial = found?.more == true
    rows = Self.merged(quick + (found?.matches ?? []))
  }
}

struct ShelfMatches<Row: View>: View {
  @Environment(AccountReader.self) private var account
  let owner: String
  let term: String
  let tagged: Bool
  let attempt: Int
  let found: ([ShelfRow]) -> Void
  let row: (ShelfRow) -> Row
  @State private var results = ShelfSearch()
  @State private var list = ShelfList()

  var body: some View {
    Section {
      if tagged {
        if let failure = list.failure { RetryRow(message: failure) { Task { await load() } } }
        ForEach(list.rows, content: row)
        if !list.loaded && list.failure == nil {
          ProgressView("Finding articles")
        } else if list.loaded && list.rows.isEmpty && list.failure == nil {
          Text("No articles carry this topic.")
        }
        if list.cursor != nil {
          if let failure = list.pageFailure {
            RetryRow(message: failure) { Task { await more() } }
          } else {
            Button("More articles") { Task { await more() } }
          }
        }
      } else if term.count < 2 {
        Text("Enter at least two characters.")
      } else if term.utf16.count > 2000 {
        Text("Try a shorter search.")
      } else {
        ForEach(results.rows, content: row)
        if results.searching {
          ProgressView(results.rows.isEmpty ? "Searching" : "Finding related articles")
        } else if results.failed {
          RetryRow(message: "Some searches failed. Results may be incomplete.") {
            Task { await load() }
          }
        } else if results.rows.isEmpty {
          PaperBlank(search: term)
        } else if results.partial {
          Text("These are the closest matches. Add more detail to narrow the search.")
            .font(.footnote).foregroundStyle(DeskColor.muted)
        }
      }
    }
    .onChange(of: tagged ? list.rows : results.rows, initial: true) { found($1) }
    .task(id: attempt) {
      guard (try? await Task.sleep(for: .milliseconds(350))) != nil else { return }
      await load()
    }
  }

  private func load() async {
    guard account.owner == owner else { return }
    if tagged {
      await list.reload { try await TaggedEntry.page(term, after: $0, from: account) }
    } else if term.count >= 2 && term.utf16.count <= 2000 {
      await results.find(term, owner: owner, from: account)
    }
  }

  private func more() async {
    guard account.owner == owner else { return }
    await list.more { try await TaggedEntry.page(term, after: $0, from: account) }
  }
}
