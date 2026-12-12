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
  var position = 0
  var audioPosition = 0
  var finished = false
  var favorite = false
  var marks = Set<Int>()
  var notes = [Int: String]()
  var summary = ""
  var minutes: Int {
    max(1, paragraphs.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count } / 210)
  }
  var source: String {
    author ?? url?.host()?.replacingOccurrences(of: "www.", with: "") ?? "On my device"
  }

  static func split(_ text: String) -> [String] {
    text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter {
      !$0.isEmpty
    }
  }

  static func extract(_ html: String, url: URL) throws -> Story {
    let doc = try SwiftSoup.parse(html)
    try doc.select("nav,footer,aside,script,style,form,noscript,[hidden]").remove()
    let articles = try doc.select("article").array()
    let root =
      try articles.max { try $0.text().count < $1.text().count } ?? doc.select("main").first()
      ?? doc.body()
    guard let root else { throw ReaderError.empty }
    let lines = try root.select("h2,h3,p,li,pre").array().compactMap { node -> String? in
      if try node.tagName() == "li" && !node.select("p").isEmpty() { return nil }
      let text = try node.text()
      return text.isEmpty ? nil : text
    }
    guard !lines.isEmpty else { throw ReaderError.empty }
    let title = try doc.select("h1").first()?.text() ?? doc.title()
    return Story(
      title: title.isEmpty ? url.host() ?? "Article" : title, url: url, paragraphs: lines,
      author: try doc.select("meta[name=author]").first()?.attr("content"))
  }

  static func download(_ url: URL) async throws -> Story {
    let (data, response) = try await URLSession.shared.data(from: url)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
      http.mimeType == "text/html", data.count < 8_000_000,
      let html = String(data: data, encoding: .utf8)
    else { throw ReaderError.empty }
    return try extract(html, url: url)
  }
}

enum ReaderError: String, LocalizedError {
  case empty = "No readable text found. Open the original and paste the article text."
  case login = "Sign in to Marginalia with your email and password."
  case service = "The reading desk could not load your articles. Try again later."
  case invalid = "Enter a web address that starts with https:// or paste article text."
  var errorDescription: String? { rawValue }
}

@MainActor @Observable final class Library {
  var stories: [Story] = []
  var pending: [URL] = []
  var message: String?
  var busy = false
  var loading = Set<URL>()
  private var writable = false
  private let file = URL.applicationSupportDirectory.appending(path: "Library.json")

  init() {
    do {
      try FileManager.default.createDirectory(
        at: .applicationSupportDirectory, withIntermediateDirectories: true)
      if FileManager.default.fileExists(atPath: file.path) {
        stories = try JSONDecoder().decode([Story].self, from: Data(contentsOf: file))
      }
      writable = true
    } catch { message = error.localizedDescription }
  }

  func persist() throws {
    guard writable else { throw CocoaError(.fileReadCorruptFile) }
    try JSONEncoder().encode(stories).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  func save() {
    do { try persist() } catch { message = error.localizedDescription }
  }

  func add(_ story: Story) throws {
    if !stories.contains(where: {
      ($0.url != nil && $0.url == story.url)
        || ($0.remoteID != nil && $0.remoteID == story.remoteID)
    }) {
      stories.insert(story, at: 0)
    }
    try persist()
  }

  func receive() async {
    do {
      pending = try Inbox.links()
      for url in pending { await fetch(url) }
    } catch { message = error.localizedDescription }
  }

  func fetch(_ url: URL) async {
    guard loading.insert(url).inserted else { return }
    defer { loading.remove(url) }
    do {
      if !stories.contains(where: { $0.url == url }) {
        try add(await Story.download(url))
      } else {
        try persist()
      }
      try dismiss(url)
    } catch {
      if !pending.contains(url) { pending.append(url) }
      message = error.localizedDescription
    }
  }

  func dismiss(_ url: URL) throws {
    try Inbox.remove(url)
    pending.removeAll { $0 == url }
  }

  func refresh(email: String = "", password: String = "") async throws {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    let items = try await DeskService.unread(email: email, password: password)
    for item in items.reversed() {
      guard let content = item.content else { continue }
      let paragraphs = Story.split(content)
      guard !paragraphs.isEmpty else { continue }
      let url = URL(string: item.url).flatMap { $0.isArticle ? $0 : nil }
      if stories.contains(where: { $0.remoteID == item._id || (url != nil && $0.url == url) }) {
        continue
      }
      stories.insert(
        Story(
          title: item.title, url: url, paragraphs: paragraphs, author: item.author,
          remoteID: item._id), at: 0)
    }
    try persist()
  }
}
