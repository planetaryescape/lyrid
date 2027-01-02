import CoreSpotlight
import CryptoKit
import Foundation

protocol LyridSpotlightIndex: Sendable {
  func add(_ entities: [StoryEntity]) async throws
  func remove(_ ids: [UUID]) async throws
  func clear() async throws
}

struct LyridDeviceSpotlight: LyridSpotlightIndex {
  func add(_ entities: [StoryEntity]) async throws {
    guard !entities.isEmpty else { return }
    try await CSSearchableIndex.default().indexAppEntities(entities)
  }

  func remove(_ ids: [UUID]) async throws {
    guard !ids.isEmpty else { return }
    try await CSSearchableIndex.default().deleteAppEntities(
      identifiedBy: ids, ofType: StoryEntity.self)
  }

  func clear() async throws {
    try await CSSearchableIndex.default().deleteAppEntities(ofType: StoryEntity.self)
  }
}

actor LyridSpotlightShelf {
  private struct Record: Codable {
    var build: String
    var digests: [String: String]
  }

  private let index: LyridSpotlightIndex
  private let file: URL
  private let build: String
  private var last: Task<Void, Error>?

  init(
    index: LyridSpotlightIndex = LyridDeviceSpotlight(),
    file: URL? = nil,
    build: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
  ) {
    self.index = index
    if let file {
      self.file = file
    } else {
      let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      self.file = base
        .appendingPathComponent("LyridEffect", isDirectory: true)
        .appendingPathComponent("Spotlight.json", isDirectory: false)
    }
    self.build = build
  }

  func update(_ articles: [LyridArticle]) async throws {
    let before = last
    let turn = Task {
      _ = await before?.result
      try await self.apply(articles)
    }
    last = turn
    try await turn.value
  }

  private func apply(_ articles: [LyridArticle]) async throws {
    let saved = (try? Data(contentsOf: file)).flatMap {
      try? JSONDecoder().decode(Record.self, from: $0)
    }
    let known = saved?.digests ?? [:]
    var next = [String: String]()
    var changed = [StoryEntity]()
    for article in articles {
      guard let entity = StoryEntity(article),
        !entity.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { continue }
      let id = entity.id.uuidString
      let digest = Self.digest(article)
      next[id] = digest
      if saved?.build != build || known[id] != digest {
        changed.append(entity)
      }
    }
    let gone = known.keys.filter { next[$0] == nil }
    guard saved == nil || !changed.isEmpty || !gone.isEmpty else { return }
    if saved == nil {
      try await index.clear()
    }
    var pending = known
    for entity in changed {
      pending[entity.id.uuidString] = ""
    }
    try record(pending)
    if !gone.isEmpty {
      try await index.remove(gone.compactMap(UUID.init(uuidString:)))
    }
    if !changed.isEmpty {
      try await index.add(changed)
    }
    try record(next)
  }

  private func record(_ digests: [String: String]) throws {
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(Record(build: build, digests: digests)).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  static func digest(_ article: LyridArticle) -> String {
    var hash = SHA256()
    let fields =
      [
        article.title, article.source, article.url ?? "", article.accountID ?? "",
        article.remoteID ?? "",
      ] + article.paragraphs + article.notesSortedValues
    for text in fields {
      hash.update(data: Data(text.utf8))
      hash.update(data: Data([0]))
    }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }
}
