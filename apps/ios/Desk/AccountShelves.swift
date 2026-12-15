import Foundation
import Observation

struct ShelfRow: Identifiable, Equatable {
  enum Kind { case article, book, unknown }

  let id: String
  let title: String
  var details: [String] = []
  var note: String?
  var rating: Int?
  var url: String? = nil
  var kind = Kind.unknown

  static func length(_ minutes: Double?) -> String? {
    guard let minutes, minutes > 0 else { return nil }
    return "\(Int(minutes.rounded(.up))) min"
  }

  static func kind(url: String?) -> Kind {
    guard let url, let scheme = URL(string: url)?.scheme?.lowercased() else { return .unknown }
    return ["http", "https"].contains(scheme) ? .article : .unknown
  }
}

struct ShelfPage {
  var rows: [ShelfRow]
  var cursor: String?
}

struct PagedEntries<Entry: Decodable>: Decodable {
  let page: [Entry]
  let isDone: Bool
  let continueCursor: String

  func rows(_ row: (Entry) -> ShelfRow) -> ShelfPage {
    ShelfPage(rows: page.map(row), cursor: isDone ? nil : continueCursor)
  }
}

struct QueueEntry: Decodable {
  let _id: String
  let title: String
  let source: String?
  let url: String?
  let minutes: Double?
  let reading: Bool?

  var row: ShelfRow {
    ShelfRow(
      id: _id, title: title,
      details: [source, ShelfRow.length(minutes), reading == true ? "Reading" : nil]
        .compactMap { $0 },
      url: url,
      kind: source?.hasPrefix("Book · ") == true ? .book : .article)
  }
}

struct KeptEntry: Decodable {
  struct Article: Decodable {
    let _id: String
    let title: String
    let url: String
    let author: String?
    let estimatedReadMinutes: Double?
    let annotationStatus: String?
    let reading: Bool?
  }
  let article: Article

  var row: ShelfRow {
    ShelfRow(
      id: article._id, title: article.title,
      details: [
        article.author?.nonEmpty, ShelfRow.length(article.estimatedReadMinutes),
        article.reading == true ? "Reading" : nil,
        article.annotationStatus == "pending" ? "Annotating" : nil,
      ].compactMap { $0 },
      url: article.url,
      kind: ShelfRow.kind(url: article.url))
  }
}

struct ImpressionEntry: Decodable {
  let articleId: String
  let title: String
  let author: String?
  let rating: Double?
  let tags: [String]
  let note: String?

  var row: ShelfRow {
    ShelfRow(
      id: articleId, title: title,
      details: [
        author?.nonEmpty, tags.isEmpty ? nil : tags.joined(separator: ", "),
      ].compactMap { $0 },
      note: note, rating: rating.map { Int($0) })
  }
}

struct SearchEntry: Decodable {
  let articleId: String
  let title: String
  let author: String?
  let source: String?
  let url: String?
  let minutes: Double?
  let status: String?

  var row: ShelfRow {
    ShelfRow(
      id: articleId, title: title,
      details: [
        source?.nonEmpty ?? author?.nonEmpty, ShelfRow.length(minutes), status,
      ].compactMap { $0 },
      url: url,
      kind: ShelfRow.kind(url: url))
  }
}

enum AccountShelf: String, CaseIterable {
  case upNext = "Up next"
  case saved = "Saved"
  case loved = "Loved"
  case finished = "Finished"
  case books = "Books"

  var empty: String {
    switch self {
    case .upNext: "Nothing is waiting to be read."
    case .saved: "You haven’t saved anything yet."
    case .loved: "No loved articles yet."
    case .finished: "Rate a piece after you read it. Your ratings and notes gather here."
    case .books: "You have no unfinished or downloaded books."
    }
  }

  static func options(_ count: Int, after cursor: String?) -> [String: Any] {
    let place: Any = cursor ?? NSNull()
    let options: [String: Any] = ["numItems": count, "cursor": place]
    return ["paginationOpts": options]
  }

  @MainActor func page(after cursor: String?, from account: AccountReader) async throws -> ShelfPage
  {
    switch self {
    case .upNext:
      let result: PagedEntries<QueueEntry> = try await account.query(
        "home:upNextPage", Self.options(8, after: cursor))
      return result.rows(\.row)
    case .saved:
      let result: PagedEntries<KeptEntry> = try await account.query(
        "savedArticles:page", Self.options(12, after: cursor))
      return result.rows(\.row)
    case .loved:
      let result: PagedEntries<KeptEntry> = try await account.query(
        "lovedArticles:page", Self.options(12, after: cursor))
      return result.rows(\.row)
    case .finished:
      let result: [ImpressionEntry] = try await account.query("impressions:listRecent", [:])
      return ShelfPage(rows: result.map(\.row))
    case .books:
      let result: PagedEntries<QueueEntry> = try await account.query(
        "home:upNextPage", Self.options(1, after: nil))
      return ShelfPage(rows: result.page.map(\.row).filter { $0.kind == .book })
    }
  }
}

@MainActor @Observable final class ShelfList {
  typealias Fetch = @MainActor (String?) async throws -> ShelfPage

  private(set) var rows: [ShelfRow] = []
  private(set) var cursor: String?
  private(set) var loaded = false
  private(set) var reloading = false
  private(set) var failure: String?
  private(set) var pageFailure: String?
  @ObservationIgnored private var generation = 0

  func reload(_ fetch: Fetch) async {
    generation += 1
    let current = generation
    reloading = true
    failure = nil
    defer { if current == generation { reloading = false } }
    do {
      let result = try await page(after: nil, fetch)
      guard current == generation else { return }
      rows = Self.unique(result.rows)
      cursor = result.cursor
      pageFailure = nil
      loaded = true
    } catch {
      if current == generation && !Task.isCancelled { failure = error.plain }
    }
  }

  func more(_ fetch: Fetch) async {
    guard !reloading, let cursor else { return }
    generation += 1
    let current = generation
    pageFailure = nil
    do {
      let result = try await page(after: cursor, fetch)
      guard current == generation else { return }
      rows = Self.unique(rows + result.rows)
      self.cursor = result.cursor
    } catch {
      if current == generation && !Task.isCancelled { pageFailure = error.plain }
    }
  }

  private func page(after cursor: String?, _ fetch: Fetch) async throws -> ShelfPage {
    var result = try await fetch(cursor)
    while result.rows.isEmpty, let next = result.cursor {
      try Task.checkCancellation()
      result = try await fetch(next)
    }
    try Task.checkCancellation()
    return result
  }

  nonisolated static func unique(_ rows: [ShelfRow]) -> [ShelfRow] {
    var seen = Set<String>()
    return rows.filter { seen.insert($0.id).inserted }
  }
}

struct OfflineCopies {
  private var articles: [String: Story] = [:]
  private var books: [String: [Int: Story]] = [:]
  private var order: [String] = []

  init(_ stories: [Story]) {
    for story in stories {
      guard story.accountID != nil, let remoteID = story.remoteID else { continue }
      let part = Self.part(remoteID)
      if let unit = part.unit {
        if books[part.article] == nil { order.append(part.article) }
        if books[part.article]?[unit] == nil {
          books[part.article, default: [:]][unit] = story
        }
      } else if articles[part.article] == nil {
        articles[part.article] = story
      }
    }
  }

  static func part(_ remoteID: String) -> (article: String, unit: Int?) {
    guard let range = remoteID.range(of: "?unit=") else { return (remoteID, nil) }
    return (String(remoteID[..<range.lowerBound]), Int(remoteID[range.upperBound...]))
  }

  func copy(of article: String, unit: Int?) -> Story? {
    guard let unit else { return articles[article] }
    return books[article]?[unit]
  }

  func chapters(of book: String) -> [Int: Story] { books[book] ?? [:] }

  func availability(of row: ShelfRow) -> String? {
    if articles[row.id] != nil { return "Available offline" }
    let count = chapters(of: row.id).count
    guard count > 0 else { return nil }
    return count == 1 ? "1 chapter offline" : "\(count) chapters offline"
  }

  func shelf(adding rows: [ShelfRow], owner: String) -> [ShelfRow] {
    let local = order.compactMap { id -> ShelfRow? in
      guard let story = books[id]?.values.first(where: { $0.accountID == owner }) else {
        return nil
      }
      return ShelfRow(id: id, title: story.title, kind: .book)
    }
    return ShelfList.unique(rows + local)
  }
}

@MainActor enum AccountCopy {
  static func open(
    _ articleID: String, unit: Int? = nil, signedIn: Bool, stories: [Story],
    read: @MainActor (String, Int?) async throws -> Story, show: (Story) -> Void
  ) async throws {
    let copy = OfflineCopies(stories).copy(of: articleID, unit: unit)
    guard signedIn else {
      guard let copy else { throw ReaderError.login }
      show(copy)
      return
    }
    let story: Story
    do {
      story = try await read(articleID, unit)
    } catch {
      try Task.checkCancellation()
      switch error {
      case ReaderError.changed: throw error
      default: break
      }
      guard let copy else { throw error }
      show(copy)
      return
    }
    try Task.checkCancellation()
    show(story)
  }

  static func address(_ articleID: String) -> URL {
    AccountReader.root.appending(path: "read").appending(path: articleID)
  }
}

@MainActor @Observable final class StoryOpening {
  private(set) var active: String?
  var failure: String?
  private(set) var failedID: String?
  private(set) var retriable = false
  private(set) var subject = "article"
  @ObservationIgnored private var task: Task<Void, Never>?
  @ObservationIgnored private var work: (@MainActor () async throws -> Void)?

  func again() {
    if let failedID, let work { begin(failedID, of: subject, work) }
  }

  func begin(
    _ id: String, of subject: String = "article",
    _ work: @escaping @MainActor () async throws -> Void
  ) {
    guard active != id else { return }
    self.subject = subject
    self.work = work
    task?.cancel()
    active = id
    failure = nil
    task = Task {
      do {
        try await work()
      } catch {
        if !Task.isCancelled {
          failedID = id
          retriable = error as? ReaderError != .gone
          failure = error.plain
        }
      }
      if !Task.isCancelled { active = nil }
    }
  }

  func cancel() {
    task?.cancel()
    active = nil
  }
}
