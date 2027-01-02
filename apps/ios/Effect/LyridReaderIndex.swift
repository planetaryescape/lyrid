import CryptoKit
import Foundation
import SQLite3

struct LyridArticle: Codable, Equatable, Sendable {
  let id: String
  let title: String
  let url: String?
  let paragraphs: [String]
  let author: String?
  let remoteID: String?
  let accountID: String?
  let notes: [String: String]?
  let position: Int?
  let finished: Bool?

  var source: String {
    if let author, !author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return author
    }
    if let url, let host = URL(string: url)?.host() {
      return host.replacingOccurrences(of: "www.", with: "")
    }
    return "On my device"
  }

  var minutes: Int { Self.minutes(paragraphs) }

  var remainingMinutes: Int {
    finished == true ? 0 : max(1, Self.minutes(Array(paragraphs.dropFirst(max(0, position ?? 0)))))
  }

  var notesSortedValues: [String] {
    (notes ?? [:]).sorted { Self.keyBefore($0.key, $1.key) }.map(\.value)
  }

  var contentDescription: String {
    "\(source) · \(minutes) min\n" + String(paragraphs.first?.prefix(280) ?? "")
  }

  var searchableText: String {
    String((notesSortedValues + paragraphs).joined(separator: "\n").prefix(200_000))
  }

  var remoteParts: (article: String, unit: Int?) {
    guard let remoteID else { return (id, nil) }
    guard let range = remoteID.range(of: "?unit=") else { return (remoteID, nil) }
    return (String(remoteID[..<range.lowerBound]), Int(remoteID[range.upperBound...]))
  }

  private static func keyBefore(_ left: String, _ right: String) -> Bool {
    if let a = Int(left), let b = Int(right) { return a < b }
    return left < right
  }

  private static func minutes(_ paragraphs: [String]) -> Int {
    (paragraphs.reduce(0) { $0 + words($1) } + 209) / 210
  }

  static func words(_ text: String) -> Int {
    var count = 0
    var inside = false
    for scalar in text.unicodeScalars {
      let space = scalar.isASCII
        ? scalar == " " || (9...13).contains(scalar.value)
        : scalar.properties.isWhitespace
      if !space, !inside { count += 1 }
      inside = !space
    }
    return count
  }
}

enum LyridStoryIndex {
  static func libraryDirectory() -> URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("LyridEffect", isDirectory: true)
      .appendingPathComponent("Library", isDirectory: true)
  }

  static func load() -> [LyridArticle] {
    guard let directory = libraryDirectory() else { return [] }
    return load(directory: directory)
  }

  static func load(directory: URL) -> [LyridArticle] {
    let sqlite = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    if FileManager.default.fileExists(atPath: sqlite.path), let rows = readSQLite(sqlite) {
      return rows
    }
    let legacy = directory.appendingPathComponent("Library.json", isDirectory: false)
    guard let data = try? Data(contentsOf: legacy),
      let articles = try? JSONDecoder().decode([LyridArticle].self, from: data)
    else { return [] }
    return articles
  }

  private static func readSQLite(_ url: URL) -> [LyridArticle]? {
    var database: OpaquePointer?
    guard sqlite3_open_v2(url.path, &database, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK,
      let database
    else {
      if let database { sqlite3_close(database) }
      return nil
    }
    defer { sqlite3_close(database) }
    var statement: OpaquePointer?
    guard
      sqlite3_prepare_v2(database, "SELECT body FROM stories ORDER BY rank DESC", -1, &statement, nil)
        == SQLITE_OK,
      let statement
    else { return nil }
    defer { sqlite3_finalize(statement) }
    var articles: [LyridArticle] = []
    while sqlite3_step(statement) == SQLITE_ROW {
      guard let bytes = sqlite3_column_blob(statement, 0) else { continue }
      let count = Int(sqlite3_column_bytes(statement, 0))
      guard count > 0, count <= 16 * 1024 * 1024 else { continue }
      let data = Data(bytes: bytes, count: count)
      if let article = try? JSONDecoder().decode(LyridArticle.self, from: data) {
        articles.append(article)
      }
    }
    return articles
  }
}
