import Darwin
import Foundation

public final class EffectShareOutbox: @unchecked Sendable {
  public static let shared = EffectShareOutbox()

  private let directory: URL
  private let lockURL: URL
  private let manifestURL: URL
  private let available: Bool
  private let maxBytesPDF = 60 * 1024 * 1024
  private let maxBytesEPUB = 32 * 1024 * 1024

  public init(directory: URL? = nil) {
    let resolved: URL
    if let directory {
      resolved = directory
      self.available = true
    } else if let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: EffectShareConstants.appGroup
    ) {
      resolved = container.appendingPathComponent("ShareInbox", isDirectory: true)
      self.available = true
    } else {
      resolved = FileManager.default.temporaryDirectory
        .appendingPathComponent("LyridEffectShareUnavailable", isDirectory: true)
      self.available = false
    }
    self.directory = resolved
    self.lockURL = resolved.appendingPathComponent("outbox.lock")
    self.manifestURL = resolved.appendingPathComponent("items.json")
  }

  public var isAvailable: Bool { available }

  public func enqueueLink(
    url: String, title: String?, accountKey: String
  ) throws -> ShareOutboxItem {
    guard EffectShareValidation.articleURL(url) != nil else {
      throw EffectShareError.invalidLink
    }
    let item = ShareOutboxItem(
      kind: .link, accountKey: accountKey, url: url,
      title: Self.cleanTitle(title))
    try mutate { items in
      items.append(item)
    }
    return item
  }

  public func enqueueDocument(
    fileURL: URL, fileName: String, format: String, accountKey: String
  ) throws -> ShareOutboxItem {
    guard format == "pdf" || format == "epub" else {
      throw EffectShareError.invalidFile
    }
    let scoped = fileURL.startAccessingSecurityScopedResource()
    defer { if scoped { fileURL.stopAccessingSecurityScopedResource() } }
    let values = try? fileURL.resourceValues(forKeys: [.fileSizeKey])
    guard let size = values?.fileSize, size > 0 else {
      throw EffectShareError.unreadable
    }
    let limit = format == "epub" ? maxBytesEPUB : maxBytesPDF
    guard size <= limit else {
      throw EffectShareError.fileTooLarge(limit / 1024 / 1024)
    }
    let cleanName = Self.safeFileName(fileName, format: format)
    let id = UUID()
    let relativePath = "files/\(id.uuidString)/\(cleanName)"
    let destination = directory.appendingPathComponent(relativePath)
    let folder = destination.deletingLastPathComponent()
    do {
      try FileManager.default.createDirectory(
        at: folder, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.complete])
      try FileManager.default.copyItem(at: fileURL, to: destination)
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.complete], ofItemAtPath: destination.path)
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw EffectShareError.unreadable
    }
    let item = ShareOutboxItem(
      id: id, kind: .document, accountKey: accountKey, title: Self.cleanTitle(fileName),
      fileName: cleanName, format: format, relativePath: relativePath)
    do {
      try mutate { items in
        items.append(item)
      }
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw error
    }
    return item
  }

  public func items() -> [ShareOutboxItem] {
    guard available else { return [] }
    return (try? readItems()) ?? []
  }

  public func count() -> Int {
    items().count
  }

  public func claim(_ id: UUID, lease: TimeInterval = 120) -> Bool {
    let now = Date()
    var claimed = false
    _ = try? mutate { items in
      guard let index = items.firstIndex(where: { $0.id == id }) else { return }
      if let leaseUntil = items[index].leaseUntil, leaseUntil > now { return }
      items[index].leaseUntil = now.addingTimeInterval(lease)
      claimed = true
    }
    return claimed
  }

  public func release(_ id: UUID, problem: String? = nil) {
    _ = try? mutate { items in
      guard let index = items.firstIndex(where: { $0.id == id }) else { return }
      items[index].leaseUntil = nil
      items[index].problem = problem
    }
  }

  public func remove(_ id: UUID) {
    var removedPath: String?
    _ = try? mutate { items in
      guard let index = items.firstIndex(where: { $0.id == id }) else { return }
      removedPath = items[index].relativePath
      items.remove(at: index)
    }
    if let removedPath {
      let folder = directory.appendingPathComponent(removedPath)
        .deletingLastPathComponent()
      try? FileManager.default.removeItem(at: folder)
      let files = directory.appendingPathComponent("files", isDirectory: true)
      if let contents = try? FileManager.default.contentsOfDirectory(atPath: files.path),
        contents.isEmpty
      {
        try? FileManager.default.removeItem(at: files)
      }
    }
  }

  public func fileURL(for item: ShareOutboxItem) -> URL? {
    guard let relativePath = item.relativePath else { return nil }
    let url = directory.appendingPathComponent(relativePath)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    return url
  }

  private func readItems() throws -> [ShareOutboxItem] {
    guard FileManager.default.fileExists(atPath: manifestURL.path) else { return [] }
    let data = try Data(contentsOf: manifestURL)
    guard !data.isEmpty else { return [] }
    return try JSONDecoder().decode([ShareOutboxItem].self, from: data)
  }

  private func mutate(_ body: (inout [ShareOutboxItem]) throws -> Void) throws {
    guard available else { throw EffectShareError.unavailable }
    return try withLock {
      try prepareDirectory()
      var items = try readItems()
      try body(&items)
      let data = try JSONEncoder().encode(items)
      try data.write(
        to: manifestURL, options: [.atomic, .completeFileProtection])
    }
  }

  private func prepareDirectory() throws {
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    var excluded = URLResourceValues()
    excluded.isExcludedFromBackup = true
    var folder = directory
    try? folder.setResourceValues(excluded)
  }

  private func withLock<T>(_ body: () throws -> T) throws -> T {
    try prepareDirectory()
    let descriptor = open(lockURL.path, O_CREAT | O_RDWR, 0o600)
    guard descriptor >= 0 else { throw EffectShareError.unavailable }
    defer {
      flock(descriptor, LOCK_UN)
      close(descriptor)
    }
    guard flock(descriptor, LOCK_EX) == 0 else {
      throw EffectShareError.unavailable
    }
    return try body()
  }

  private static func cleanTitle(_ value: String?) -> String? {
    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !trimmed.isEmpty else { return nil }
    return String(trimmed.prefix(200))
  }

  private static func safeFileName(_ value: String, format: String) -> String {
    let last = URL(fileURLWithPath: value).lastPathComponent
    let fallback = format == "epub" ? "Untitled.epub" : "Untitled.pdf"
    let trimmed = last.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = trimmed.isEmpty ? fallback : String(trimmed.prefix(180))
    let ext = "." + format
    return base.lowercased().hasSuffix(ext) ? base : base + ext
  }
}
