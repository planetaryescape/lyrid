import CoreFoundation
import Foundation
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
  var minutes: Int { max(1, Self.minutes(paragraphs[...])) }
  var remainingMinutes: Int {
    finished ? 0 : max(1, Self.minutes(paragraphs.dropFirst(max(0, position))))
  }
  var source: String {
    if let author, !author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return author }
    return url?.host()?.replacingOccurrences(of: "www.", with: "") ?? "On my device"
  }

  private static func minutes(_ text: ArraySlice<String>) -> Int {
    (text.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count } + 209) / 210
  }

  static func split(_ text: String) -> [String] {
    text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter {
      !$0.isEmpty
    }
  }

  static func extract(_ html: String, url: URL) throws -> Story {
    let doc = try SwiftSoup.parse(html)
    try doc.select("nav,footer,aside,form,button,select,dialog,[hidden]").remove()
    let articles = try doc.select("article, main").array()
      .map { (element: $0, length: try $0.text().count) }
    let roots = [
      articles.max { $0.length < $1.length }?.element, doc.body(),
    ].compactMap { $0 }
    let headings = try roots.flatMap { try $0.select("h1").array() }.map { try $0.text() }
    let title = try headings.first { !$0.isEmpty } ?? doc.title()
    var lines: [String] = []
    for root in roots where lines.isEmpty { lines = try blocks(in: root, without: title) }
    guard !lines.isEmpty else { throw ReaderError.empty }
    return Story(
      title: title.isEmpty ? url.host() ?? "Article" : title, url: url, paragraphs: lines,
      author: try doc.select("meta[name=author]").first()?.attr("content"))
  }

  static func blocks(in root: Element, without title: String) throws -> [String] {
    try root.select("script,style,noscript,template,iframe,svg,textarea").remove()
    for heading in try root.select("h1").array() where try heading.text() == title {
      try heading.remove()
    }
    let reader = BlockReader()
    try root.traverse(reader)
    reader.flush()
    return reader.blocks
  }

  static func paragraphs(html: String?, text: String?, title: String) -> [String] {
    let plain = split(text ?? "")
    guard let html, let body = try? SwiftSoup.parse(html).body(),
      let length = try? body.text().filter({ !$0.isWhitespace }).count,
      let blocks = try? blocks(in: body, without: title), !blocks.isEmpty
    else { return plain }
    let decoded = (try? Parser.unescapeEntities(text ?? "", false)) ?? text ?? ""
    let expected = decoded.filter { !$0.isWhitespace }.count
    return length * 10 >= expected * 9 ? blocks : plain
  }

  static func importing(_ items: [DeskService.Item]) async -> [Story] {
    items.compactMap { item in
      let lines = paragraphs(html: item.contentHtml, text: item.content, title: item.title)
      guard !lines.isEmpty else { return nil }
      let url = URL(string: item.url).flatMap { $0.isArticle ? $0.secured : nil }
      return Story(
        title: item.title, url: url, paragraphs: lines, author: item.author, remoteID: item._id)
    }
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

private final class BlockReader: NodeVisitor {
  private static let inline: Set = ["ins", "del", "s", "math"]
  private(set) var blocks: [String] = []
  private var buffer = ""
  private var depth = 0

  func head(_ node: Node, _ level: Int) {
    if let text = node as? TextNode {
      let value = text.getWholeText()
      buffer += depth > 0 ? value : String(value.map { $0.isWhitespace ? " " : $0 })
    } else if let element = node as? Element {
      if element.tagName() == "br" { buffer += "\n" }
      boundary(element)
      if element.tagName() == "pre" { depth += 1 }
    }
  }

  func tail(_ node: Node, _ level: Int) {
    guard let element = node as? Element else { return }
    boundary(element)
    if element.tagName() == "pre" { depth -= 1 }
  }

  func flush() {
    defer { buffer = "" }
    if depth > 0 {
      let code = buffer.trimmingCharacters(in: .newlines)
      if !code.allSatisfy(\.isWhitespace) { blocks.append(code) }
      return
    }
    let lines = buffer.split(separator: "\n", omittingEmptySubsequences: false)
      .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    blocks += lines.split(whereSeparator: \.isEmpty).map { $0.joined(separator: "\n") }
  }

  private func boundary(_ element: Element) {
    guard element.isBlock(), !Self.inline.contains(element.tagName()) else { return }
    if depth > 0 && element.tagName() != "pre" {
      if !buffer.isEmpty && !buffer.hasSuffix("\n") { buffer += "\n" }
    } else {
      flush()
    }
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
  case incompleteMarks = "The account returned only the first 500 marks. Your changes are still on this device."
  case conflict =
    "Your reflection changed on both devices. Your local words are safe. Compare them in your account before syncing."
  case changed =
    "This book section has changed. Your download is safe. Open the current section in your account."
  case licensed = "Read this licensed passage in your account. It can’t be downloaded."
  case unavailable = "The site couldn’t serve this page. Try again or open the original."
  case blocked = "This site wants to check something with you first. Choose Open page and the article saves itself."
  case format = "This link isn’t a web page. Paste the text to read it offline."
  case size = "This page is too large to download. Paste the text instead."
  case empty = "No readable text found. Open the original and paste the article text."
  case login = "Sign in to Marginalia with your email and password."
  case service = "The reading desk could not load your articles. Try again later."
  case companion =
    "Sign in for answers, or turn on Apple Intelligence to get them from this device."
  case device =
    "This device couldn’t answer. Choose Account models in Settings, or check that Apple Intelligence is on."
  case unanswered =
    "No answer came back. Check your connection and your model in Settings, then try again."
  case downloading = "This article is downloading. Remove it when the download stops."
  case invalid = "Enter a web address that starts with https:// or paste article text."
  var errorDescription: String? { rawValue }

  init(status: Int) { self = [401, 403, 429, 503].contains(status) ? .blocked : .unavailable }
}

@MainActor @Observable final class Library {
  static let shared = Library()
  var stories: [Story] = []
  private var hidden: [Story] = []
  private(set) var activeAccount: String?
  @ObservationIgnored var onSave: (() -> Void)?
  func activate(_ account: String?) {
    let all = stories + hidden
    activeAccount = account
    stories = all.filter { $0.accountID == nil || $0.accountID == account }
    hidden = all.filter { $0.accountID != nil && $0.accountID != account }
  }
  var pending: [URL] = []
  var pdfToOpen: UUID?
  var importingPDF = false
  var receivingPDFs = false
  var failures: [URL: String] = [:]
  var message: String?
  var busy = false
  var loading = Set<URL>()
  private(set) var loadFailure: String?
  @ObservationIgnored private var store: StoryStore?
  private let directory: URL
  private let download: (URL) async throws -> Story

  init(
    directory: URL = .applicationSupportDirectory,
    download: @escaping (URL) async throws -> Story = { try await Story.collect($0) }
  ) {
    self.directory = directory
    self.download = download
    load()
    message = loadFailure
  }

  private func load() {
    do {
      let store = try StoryStore(directory: directory)
      self.store = store
      stories = store.saved
      hidden = []
      activate(activeAccount)
      loadFailure = nil
    } catch {
      loadFailure =
        "Marginalia could not open your saved articles. The existing files are still on this device. You cannot save articles until the library opens. The app tries again each time you return to it. Details: \(error.localizedDescription)"
    }
  }

  private func opened() throws -> StoryStore {
    guard let store else { throw StoreError(errorDescription: loadFailure) }
    return store
  }

  func persist() throws {
    try opened().commit(stories + hidden)
  }

  func save() {
    guard store != nil || !stories.isEmpty else { return }
    do {
      try persist()
      onSave?()
    } catch { message = error.localizedDescription }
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
      $0.accountID == nil && ((url != nil && $0.url?.secured == url?.secured)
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
    } catch { message = error.localizedDescription }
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
      failures[url] = error.localizedDescription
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

  func refresh(email: String = "", password: String = "") async throws -> (added: Int, skipped: Int)
  {
    guard !busy else { throw ReaderError.service }
    _ = try opened()
    busy = true
    defer { busy = false }
    let items = try await DeskService.unread(email: email, password: password)
    let imported = await Story.importing(items)
    try Task.checkCancellation()
    let before = stories.count
    try insert(imported.reversed())
    return (stories.count - before, items.count - imported.count)
  }
}
