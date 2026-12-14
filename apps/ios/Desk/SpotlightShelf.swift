import CoreSpotlight
import CryptoKit
import Foundation

protocol SpotlightIndex: Sendable {
  func add(_ items: [CSSearchableItem]) async throws
  func remove(_ ids: [String]) async throws
  func clear() async throws
}

struct DeviceSpotlight: SpotlightIndex {
  func add(_ items: [CSSearchableItem]) async throws {
    try await CSSearchableIndex.default().indexSearchableItems(items)
  }

  func remove(_ ids: [String]) async throws {
    try await CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids)
  }

  func clear() async throws {
    try await CSSearchableIndex.default().deleteAllSearchableItems()
  }
}

actor SpotlightShelf {
  private struct Record: Codable {
    var build: String
    var digests: [String: String]
  }

  private let index: SpotlightIndex
  private let file: URL
  private let build: String
  private var last: Task<Void, Error>?

  init(
    index: SpotlightIndex = DeviceSpotlight(),
    file: URL = .applicationSupportDirectory.appending(path: "Spotlight.json"),
    build: String = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
  ) {
    self.index = index
    self.file = file
    self.build = build
  }

  func update(_ stories: [Story]) async throws {
    let before = last
    let turn = Task {
      _ = await before?.result
      try await self.apply(stories)
    }
    last = turn
    try await turn.value
  }

  private func apply(_ stories: [Story]) async throws {
    let saved = (try? Data(contentsOf: file)).flatMap {
      try? JSONDecoder().decode(Record.self, from: $0)
    }
    let known = saved?.digests ?? [:]
    var next = [String: String]()
    var changed = [Story]()
    for story in stories {
      let id = story.id.uuidString
      let digest = Self.digest(story)
      next[id] = digest
      if saved?.build != build || known[id] != digest { changed.append(story) }
    }
    let gone = known.keys.filter { next[$0] == nil }
    guard saved == nil || !changed.isEmpty || !gone.isEmpty else { return }
    if saved == nil { try await index.clear() }
    let touched = changed.map { ($0.id.uuidString, "") }
    try record(known.merging(touched) { _, new in new })
    if !gone.isEmpty { try await index.remove(gone) }
    if !changed.isEmpty { try await index.add(changed.map(Self.item)) }
    try record(next)
  }

  private func record(_ digests: [String: String]) throws {
    try JSONEncoder().encode(Record(build: build, digests: digests)).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  static func digest(_ story: Story) -> String {
    var hash = SHA256()
    let notes = story.notes.sorted { $0.key < $1.key }.map(\.value)
    for text in [story.title, story.source] + story.paragraphs + notes {
      hash.update(data: Data(text.utf8))
      hash.update(data: Data([0]))
    }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }

  static func item(_ story: Story) -> CSSearchableItem {
    let details = CSSearchableItemAttributeSet(contentType: .text)
    details.title = story.title
    details.displayName = story.title
    details.authorNames = story.author.map { [$0] }
    details.contentDescription =
      "\(story.source) · \(story.minutes) min\n" + String(story.paragraphs.first?.prefix(280) ?? "")
    let notes = story.notes.sorted { $0.key < $1.key }.map(\.value)
    details.textContent = String((notes + story.paragraphs).joined(separator: "\n").prefix(200_000))
    details.contentURL = story.url
    let item = CSSearchableItem(
      uniqueIdentifier: story.id.uuidString,
      domainIdentifier: story.accountID == nil ? "device" : "account", attributeSet: details)
    item.expirationDate = .distantFuture
    return item
  }
}
