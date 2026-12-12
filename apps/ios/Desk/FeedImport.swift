import Foundation
import Observation

struct FeedEntry: Encodable, Sendable {
  let url: String
  let title: String

  static func single(_ input: String) -> Self? {
    let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URL(string: value), let scheme = url.scheme?.lowercased(),
      ["http", "https"].contains(scheme), let host = url.host, !host.isEmpty,
      url.user == nil, url.password == nil, value.utf16.count <= 4096
    else { return nil }
    return Self(url: value, title: host)
  }

  var arguments: [String: String] { ["url": url, "title": title] }
}

enum FeedFileError: String, LocalizedError {
  case size = "Choose an OPML file no larger than 2 MiB."
  case count = "Import up to 2,000 feeds at a time."
  case empty = "This file contains no feed URLs."
  case invalid = "Choose a valid OPML or XML file."
  case incomplete = "Marginalia did not confirm every feed in this batch."
  var errorDescription: String? { rawValue }
}

final class FeedFile: NSObject, XMLParserDelegate {
  private var entries: [FeedEntry] = []
  private static let limit = 2 * 1024 * 1024

  static func read(_ url: URL) throws -> [FeedEntry] {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let file = try FileHandle(forReadingFrom: url)
    defer { try? file.close() }
    return try parse(file.read(upToCount: limit + 1) ?? Data())
  }

  static func parse(_ data: Data) throws -> [FeedEntry] {
    guard data.count <= limit else { throw FeedFileError.size }
    let parser = XMLParser(data: data)
    let file = FeedFile()
    parser.delegate = file
    parser.shouldResolveExternalEntities = false
    parser.externalEntityResolvingPolicy = .never
    let valid = parser.parse()
    guard file.entries.count <= 2000 else { throw FeedFileError.count }
    guard valid, parser.parserError == nil else { throw FeedFileError.invalid }
    guard !file.entries.isEmpty else { throw FeedFileError.empty }
    return file.entries
  }

  func parser(
    _ parser: XMLParser, didStartElement name: String, namespaceURI: String?,
    qualifiedName: String?, attributes: [String: String]
  ) {
    guard name == "outline", let url = attributes["xmlUrl"] else { return }
    let title = attributes["title"] ?? ""
    entries.append(FeedEntry(url: url, title: title.isEmpty ? (attributes["text"] ?? "") : title))
    if entries.count > 2000 { parser.abortParsing() }
  }
}

@MainActor @Observable final class FeedImport {
  struct Outcome: Decodable {
    enum Status: String, Decodable { case invalid, duplicate, created }
    let url: String
    let status: Status
    let message: String?
  }

  let entries: [FeedEntry]
  private let owner: String
  private(set) var outcomes: [Outcome] = []
  var complete: Bool { outcomes.count == entries.count }

  init(entries: [FeedEntry], owner: String) {
    self.entries = entries
    self.owner = owner
  }

  func resume(using account: AccountReader) async throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    while !complete {
      try Task.checkCancellation()
      guard account.owner == owner else { throw ReaderError.login }
      var batch: [FeedEntry] = []
      for entry in entries.dropFirst(outcomes.count).prefix(10) {
        guard try encoder.encode(batch + [entry]).count <= 32 * 1024 else {
          if batch.isEmpty {
            outcomes.append(
              Outcome(
                url: String(entry.url.prefix(4096)), status: .invalid,
                message: "Feed details exceed 32 KiB."))
          }
          break
        }
        batch.append(entry)
      }
      guard !batch.isEmpty else { continue }
      let results: [Outcome] = try await account.mutate(
        "feeds:addBatch", ["entries": batch.map(\.arguments)])
      guard results.map(\.url) == batch.map(\.url) else { throw FeedFileError.incomplete }
      outcomes.append(contentsOf: results)
    }
  }
}
