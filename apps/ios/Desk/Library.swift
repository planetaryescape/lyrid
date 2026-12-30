import CoreFoundation
import Foundation
import OSLog
import Observation
import SwiftSoup

struct Story: Identifiable, Codable, Equatable {
  var id = UUID()
  var title: String
  var url: URL?
  var paragraphs: [String]
  var author: String?
  var remoteID: String?
  var accountID: String?
  var bookPart: String?
  var sync: ReaderSync?
  var pageSource: PageSource?
  var looks: [Int: LineLook]?
  var scripture: Scripture?
  var readingTimes: [UUID: ReadingTime]?
  var position = 0
  var audioPosition = 0
  var finished = false
  var favorite = false
  var marks = Set<Int>()
  var ink: [UUID: PassageInk]?
  var dictionaryLookups: [DefinitionRecord]?
  var pdfPages: [Int]?
  var pdfDigest: String?
  var notes = [Int: String]()
  var summary = ""
  var saved: Bool?
  var keptAnswers: [Int: String]?
  var reflection: String?
  var rating: Int?
  var pencil: [Int: String]?
  var remarks: [Annotation]?
  var threads: [AnswerThread]?
  var argument: Argument?
  var topics: [String]?
  var feed: StoryFeed?
  var margin: MarginState?
  var prompts: ReflectionPrompts?
  var response: String?
  var impressions: [String]?
  var parted: Bool?
  var drafts: [String: KeptDraft]?
  var stamp: OfflineStamp?
  var minutes: Int { minutes(from: 0) }
  func minutes(from index: Int) -> Int { max(1, Self.minutes(paragraphs.dropFirst(index))) }
  var remainingMinutes: Int {
    finished ? 0 : max(1, Self.minutes(paragraphs.dropFirst(max(0, position))))
  }
  var source: String {
    if let author, !author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return author }
    return url?.host()?.replacingOccurrences(of: "www.", with: "") ?? "On my device"
  }

  private static func minutes(_ text: ArraySlice<String>) -> Int {
    (text.reduce(0) { $0 + words($1) } + 209) / 210
  }

  static func words(_ text: String) -> Int {
    var count = 0
    var inside = false
    for scalar in text.unicodeScalars {
      let space =
        scalar.isASCII
        ? scalar == " " || (9...13).contains(scalar.value) : scalar.properties.isWhitespace
      if !space, !inside { count += 1 }
      inside = !space
    }
    return count
  }

  static func split(_ text: String) -> [String] {
    text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter {
      !$0.isEmpty
    }
  }

  static func extract(_ html: String, url: URL) throws -> Story {
    let doc = try SwiftSoup.parse(html, url.absoluteString)
    try doc.select("nav,footer,aside,form,button,select,dialog,[hidden]").remove()
    let articles = try doc.select("article, main").array()
      .map { (element: $0, length: try $0.text().count) }
    let roots = [
      articles.max { $0.length < $1.length }?.element, doc.body(),
    ].compactMap { $0 }
    let headings = try roots.flatMap { try $0.select("h1").array() }.map { try $0.text() }
    let title = try headings.first { !$0.isEmpty } ?? doc.title()
    var text = RichText()
    for root in roots where text.lines.isEmpty { text = try blocks(in: root, without: title) }
    guard !text.lines.isEmpty else { throw ReaderError.empty }
    var story = Story(
      title: title.isEmpty ? url.host() ?? "Article" : title, url: url, paragraphs: text.lines,
      author: try doc.select("meta[name=author]").first()?.attr("content"))
    story.looks = text.looks
    return story
  }

  static func blocks(in root: Element, without title: String) throws -> RichText {
    try root.select("script,style,noscript,template,iframe,svg,textarea").remove()
    for heading in try root.select("h1").array() where try heading.text() == title {
      try heading.remove()
    }
    let reader = BlockReader()
    try root.traverse(reader)
    return reader.finish()
  }

  static func paragraphs(html: String?, text: String?, title: String, base: URL? = nil) -> RichText
  {
    let plain = RichText(lines: split(text ?? ""))
    guard let html, let body = try? SwiftSoup.parse(html, base?.absoluteString ?? "").body(),
      let length = try? body.text().filter({ !$0.isWhitespace }).count,
      let blocks = try? blocks(in: body, without: title), !blocks.lines.isEmpty
    else { return plain }
    let decoded = (try? Parser.unescapeEntities(text ?? "", false)) ?? text ?? ""
    let expected = decoded.filter { !$0.isWhitespace }.count
    return length * 10 >= expected * 9 ? blocks : plain
  }

  static func download(_ url: URL) async throws -> Story {
    let (bytes, response) = try await URLSession.shared.bytes(from: url.secured)
    defer { bytes.task.cancel() }
    guard let http = response as? HTTPURLResponse else { throw ReaderError.unavailable }
    guard (200..<300).contains(http.statusCode) else { throw ReaderError(status: http.statusCode) }
    let pdf = http.mimeType == "application/pdf"
    guard pdf || http.mimeType == "text/html" else { throw ReaderError.format }
    let limit = pdf ? PDFText.maxBytes : 8_000_000
    guard response.expectedContentLength <= limit else { throw ReaderError.size }
    var data = Data()
    for try await byte in bytes {
      guard data.count < limit else { throw ReaderError.size }
      data.append(byte)
    }
    if pdf {
      let document = try PDFText.read(
        data: data, name: response.suggestedFilename ?? url.lastPathComponent)
      return Story.pdf(document, url: url.secured)
    }
    let declared = http.textEncodingName.flatMap { name -> String? in
      let encoding = CFStringConvertIANACharSetNameToEncoding(name as CFString)
      guard encoding != kCFStringEncodingInvalidId else { return nil }
      return String(
        data: data, encoding: .init(rawValue: CFStringConvertEncodingToNSStringEncoding(encoding)))
    }
    guard
      let html = declared ?? String(data: data, encoding: .utf8)
        ?? String(data: data, encoding: .windowsCP1252)
    else { throw ReaderError.empty }
    return try extract(html, url: url.secured)
  }
}

extension URL {
  var secured: URL {
    guard scheme?.lowercased() == "http",
      var parts = URLComponents(url: self, resolvingAgainstBaseURL: true)
    else { return self }
    parts.scheme = "https"
    if parts.port == 80 { parts.port = nil }
    return parts.url ?? self
  }
}

enum ReaderError: String, LocalizedError {
  case incompleteMarks =
    "The account returned only the first 500 marks. Your changes are still on this device."
  case changed =
    "This book section has changed. Your download is safe. Open the section again from Chapters."
  case unavailable = "The site couldn’t serve this page. Try again or open the original."
  case blocked =
    "This site wants to check something with you first. Choose Open page and the article saves itself."
  case format = "This link isn’t a web page. Paste the text to read it offline."
  case size = "This page is too large to download. Paste the text instead."
  case empty = "No readable text found. Open the original and paste the article text."
  case login = "Sign in to Lyrid first."
  case gone = "This article is no longer in your library. The copy on this device is still here."
  case service = "That didn’t go through. Try again."
  case companion =
    "Sign in for answers, connect ChatGPT, or download the offline reading model in Settings."
  case device =
    "This device couldn’t answer. Change Answer with in Settings, or check your offline model."
  case unanswered =
    "No answer came back. Check your connection and your model in Settings, then try again."
  case unreachable = "Couldn’t reach Lyrid. Check your connection and try again."
  case downloading = "This article is downloading. Remove it when the download stops."
  case invalid = "Enter a web address that starts with https:// or paste article text."
  var errorDescription: String? { rawValue }

  init(status: Int) { self = [401, 403, 429, 503].contains(status) ? .blocked : .unavailable }
}

@MainActor @Observable final class Library {
  #if DEBUG
    static let shared = Rehearsal.current?.library ?? Library()
  #else
    static let shared = Library()
  #endif
  var stories: [Story] = []
  private var hidden: [Story] = []
  @ObservationIgnored var twins: [Story] = []
  @ObservationIgnored var reading = Set<UUID>() {
    didSet { if !twins.isEmpty, reading != oldValue { onSave?() } }
  }
  @ObservationIgnored var scrolling = false

  func waitUntilNotScrolling() async {
    while scrolling && !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(120))
    }
  }
  private(set) var activeAccount: String?
  @ObservationIgnored var onSave: (() -> Void)?
  @ObservationIgnored var onDelete: ((Story) -> Void)?
  func activate(_ account: String?) {
    let all = stories + hidden
    activeAccount = account
    stories = all.filter { $0.accountID == nil || $0.accountID == account }
    hidden = all.filter { $0.accountID != nil && $0.accountID != account }
  }
  var pending: [URL] = []
  var pdfToOpen: UUID?
  var sharedPDF: SharedPDF?
  var importingPDF = false
  var receivingPDFs = false
  var failures: [URL: String] = [:]
  var message: String?
  var busy = false
  var loading = Set<URL>()
  private(set) var loadFailure: String?
  nonisolated private static let log = Logger(
    subsystem: "xyz.planetaryescape.Marginalia", category: "downloads")
  @ObservationIgnored private var store: StoryStore?
  @ObservationIgnored private var turn = 0
  private let directory: URL
  private let download: (URL) async throws -> Story

  init(
    directory: URL = .applicationSupportDirectory,
    download: @escaping (URL) async throws -> Story = { try await Story.collect($0) }
  ) {
    self.directory = directory
    self.download = download
    load()
  }

  private func load() {
    do {
      let store = try StoryStore(directory: directory)
      self.store = store
      let held = stories + hidden
      let ids = Set(held.map(\.id))
      var shelves = Set<[String]>()
      stories = []
      twins = []
      hidden = []
      for story in held + store.saved.filter({ !ids.contains($0.id) }) {
        if let shelf = story.shelf, !shelves.insert(shelf).inserted {
          twins.append(story)
        } else {
          stories.append(story)
        }
      }
      activate(activeAccount)
      loadFailure = nil
      if !held.isEmpty { save() }
    } catch {
      Self.log.error("Downloads did not open: \(String(describing: error), privacy: .public)")
      loadFailure =
        (error as? StoreError)?.errorDescription
        ?? "Lyrid couldn’t open your downloads. The files are still on this device. You can’t save new ones until they open."
    }
  }

  private func opened() throws -> StoryStore {
    guard let store else { throw StoreError(errorDescription: loadFailure) }
    return store
  }

  func persist() throws {
    let all = stories + hidden
    if store == nil, !all.isEmpty, all.allSatisfy({ $0.accountID != nil }) { return }
    let store = try opened()
    let shelves = Set(all.compactMap(\.shelf))
    let paired = twins.filter { $0.shelf.map(shelves.contains) == true }
    turn += 1
    do {
      try store.commit(all + paired, turn: turn)
      twins = paired
    } catch { throw unsaved(error) }
  }

  func persistAside() async throws {
    let all = stories + hidden
    if store == nil, !all.isEmpty, all.allSatisfy({ $0.accountID != nil }) { return }
    let store = try opened()
    let twins = twins
    turn += 1
    let turn = turn
    do {
      try await Task.detached(priority: .utility) {
        let shelves = Set(all.compactMap(\.shelf))
        let paired = twins.filter { $0.shelf.map(shelves.contains) == true }
        try store.commit(all + paired, turn: turn)
      }.value
    } catch { throw unsaved(error) }
  }

  private func unsaved(_ error: Error) -> StoreError {
    Self.log.error("Downloads did not save: \(String(describing: error), privacy: .public)")
    return StoreError(
      errorDescription:
        "This device couldn’t save your change. Check its free space, then try again.")
  }

  func removeDownloads(for account: String) throws -> (removed: [Story], kept: [Story]) {
    let store = try opened()
    var removed = (stories + hidden + twins).filter { $0.accountID == account }
    removed += try removeMigrated { $0.accountID == account }
    let visible = stories.filter { $0.accountID != account }
    let other = hidden.filter { $0.accountID != account }
    let paired = twins.filter { $0.accountID != account }
    let kept = visible + other + paired
    turn += 1
    try store.commit(kept, turn: turn)
    stories = visible
    hidden = other
    twins = paired
    reading.subtract(removed.map(\.id))
    return (removed, kept)
  }

  private func removeMigrated(where leaves: (Story) -> Bool) throws -> [Story] {
    let file = directory.appending(path: "Library.json")
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    let saved = try JSONDecoder().decode([Story].self, from: Data(contentsOf: file))
    let leaving = saved.filter(leaves)
    if !leaving.isEmpty {
      try JSONEncoder().encode(saved.filter { !leaves($0) }).write(to: file, options: .atomic)
    }
    return leaving
  }

  func held(_ article: String, for owner: String) -> [Story] {
    (stories + hidden + twins).filter { $0.copies(article, for: owner) }
  }

  func erase(_ article: String, for owner: String) async throws {
    let before = (stories, hidden, twins)
    let leaving =
      try removeMigrated { $0.copies(article, for: owner) } + held(article, for: owner)
    guard !leaving.isEmpty else { return }
    stories.removeAll { $0.copies(article, for: owner) }
    hidden.removeAll { $0.copies(article, for: owner) }
    twins.removeAll { $0.copies(article, for: owner) }
    do { try persist() } catch {
      (stories, hidden, twins) = before
      throw error
    }
    await PictureShelf.shared.forget(leaving, keeping: stories + hidden + twins)
  }

  func save() {
    guard store != nil || !stories.isEmpty else { return }
    do {
      try persist()
      onSave?()
    } catch { message = error.plain }
  }

  func saveAside() {
    guard store != nil || !stories.isEmpty else { return }
    Task {
      do {
        try await persistAside()
        onSave?()
      } catch { message = error.plain }
    }
  }

  func insert(_ additions: [Story]) throws {
    guard additions.allSatisfy({ $0.accountID == nil || $0.accountID == activeAccount }) else {
      throw ReaderError.login
    }
    let before = stories
    for story in additions {
      if let owner = story.accountID {
        if stories.contains(where: { $0.remoteID == story.remoteID && $0.accountID == owner }) {
          continue
        }
      } else if contains(url: story.url, remoteID: story.remoteID) {
        continue
      }
      stories.insert(story, at: 0)
    }
    do { try persist() } catch {
      stories = before
      throw error
    }
  }

  private func contains(url: URL?, remoteID: String? = nil) -> Bool {
    if let remoteID, remoteID.contains("?unit=") {
      return stories.contains { $0.accountID == nil && $0.remoteID == remoteID }
    }
    return stories.contains {
      $0.accountID == nil
        && ((url != nil && $0.url?.secured == url?.secured)
          || (remoteID != nil && $0.remoteID == remoteID))
    }
  }

  func add(_ story: Story) throws {
    try insert([story])
  }

  func receive() async {
    if store == nil { load() }
    if store != nil {
      await receivePDFs()
      await receivePages()
    }
    do {
      pending = try Inbox.links()
      failures = failures.filter { pending.contains($0.key) }
      for url in pending where pending.contains(url) { await fetch(url) }
    } catch { message = error.plain }
  }

  func fetch(_ url: URL) async {
    guard loading.insert(url).inserted else { return }
    defer { loading.remove(url) }
    failures[url] = nil
    do {
      _ = try opened()
      if !contains(url: url) {
        try add(await download(url.secured))
      } else {
        try persist()
      }
      try discard(url)
    } catch {
      if !pending.contains(url) { pending.append(url) }
      failures[url] = error.plain
    }
  }

  func dismiss(_ url: URL) throws {
    guard !loading.contains(url) else { throw ReaderError.downloading }
    try discard(url)
  }

  private func discard(_ url: URL) throws {
    try Inbox.remove(url)
    pending.removeAll { $0 == url }
    failures[url] = nil
  }
}
