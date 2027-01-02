import Foundation
import Security

public final class EffectShareOutbox: @unchecked Sendable {
  public static let shared = EffectShareOutbox()

  private let servicePrefix: String
  private let manifestService: String
  private let maxBytesPDF = 60 * 1024 * 1024
  private let maxBytesEPUB = 32 * 1024 * 1024
  private let chunkSize = 512 * 1024

  public init(servicePrefix: String = "xyz.planetaryescape.lyrid.effectui.share.outbox") {
    self.servicePrefix = servicePrefix
    self.manifestService = servicePrefix + ".manifest"
  }

  public var isAvailable: Bool {
    EffectShareConstants.keychainGroup != nil
  }

  public func enqueueLink(
    url: String, title: String?, html: String? = nil, text: String? = nil,
    accountKey: String
  ) throws -> ShareOutboxItem {
    guard EffectShareValidation.articleURL(url) != nil else {
      throw EffectShareError.invalidLink
    }
    let item = ShareOutboxItem(
      kind: .link, accountKey: accountKey, url: url,
      title: Self.cleanTitle(title), html: Self.capped(html, limit: 2_000_000),
      text: Self.capped(text, limit: 250_000))
    try mutate { items in
      items.append(item)
    }
    return item
  }

  private static func capped(_ value: String?, limit: Int) -> String? {
    guard let value, !value.isEmpty, value.utf8.count <= limit else { return nil }
    return value
  }

  public func enqueueDocument(
    fileURL: URL, fileName: String, format: String, accountKey: String
  ) throws -> ShareOutboxItem {
    guard format == "pdf" || format == "epub" else {
      throw EffectShareError.invalidFile
    }
    guard isAvailable else { throw EffectShareError.unavailable }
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
    var chunkCount = 0
    do {
      let handle = try FileHandle(forReadingFrom: fileURL)
      defer { try? handle.close() }
      while true {
        let chunk = try handle.read(upToCount: chunkSize) ?? Data()
        if chunk.isEmpty { break }
        try writeFileChunk(chunk, id: id, index: chunkCount)
        chunkCount += 1
        guard chunkCount <= Int(ceil(Double(limit) / Double(chunkSize))) else {
          throw EffectShareError.fileTooLarge(limit / 1024 / 1024)
        }
      }
    } catch {
      deleteFileChunks(id: id, count: chunkCount)
      if let share = error as? EffectShareError { throw share }
      throw EffectShareError.unreadable
    }
    let item = ShareOutboxItem(
      id: id, kind: .document, accountKey: accountKey, title: Self.cleanTitle(fileName),
      fileName: cleanName, format: format, chunkCount: chunkCount)
    do {
      try mutate { items in
        items.append(item)
      }
    } catch {
      deleteFileChunks(id: id, count: chunkCount)
      throw error
    }
    return item
  }

  public func items() -> [ShareOutboxItem] {
    guard isAvailable else { return [] }
    return readItems()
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
    var removed: ShareOutboxItem?
    _ = try? mutate { items in
      guard let index = items.firstIndex(where: { $0.id == id }) else { return }
      removed = items[index]
      items.remove(at: index)
    }
    if let removed, let count = removed.chunkCount {
      deleteFileChunks(id: removed.id, count: count)
    }
  }

  public func materializeFile(for item: ShareOutboxItem) throws -> URL? {
    guard item.kind == .document else { return nil }
    guard let count = item.chunkCount, count > 0, let fileName = item.fileName else {
      throw EffectShareError.unreadable
    }
    let folder = FileManager.default.temporaryDirectory
      .appendingPathComponent("ShareDelivery", isDirectory: true)
      .appendingPathComponent(item.id.uuidString, isDirectory: true)
    let destination = folder.appendingPathComponent(fileName)
    do {
      try? FileManager.default.removeItem(at: folder)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      FileManager.default.createFile(atPath: destination.path, contents: nil)
      let handle = try FileHandle(forWritingTo: destination)
      defer { try? handle.close() }
      for index in 0..<count {
        guard let chunk = readFileChunk(id: item.id, index: index) else {
          throw EffectShareError.unreadable
        }
        try handle.write(contentsOf: chunk)
      }
      return destination
    } catch {
      try? FileManager.default.removeItem(at: folder)
      if let share = error as? EffectShareError { throw share }
      throw EffectShareError.unreadable
    }
  }

  public func discardMaterializedFile(at url: URL?) {
    guard let url else { return }
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }

  private func readItems() -> [ShareOutboxItem] {
    guard let data = readData(service: manifestService, account: "items"),
      !data.isEmpty
    else { return [] }
    return (try? JSONDecoder().decode([ShareOutboxItem].self, from: data)) ?? []
  }

  private func mutate(_ body: (inout [ShareOutboxItem]) throws -> Void) throws {
    guard isAvailable else { throw EffectShareError.unavailable }
    var items = readItems()
    try body(&items)
    let data = try JSONEncoder().encode(items)
    try writeData(data, service: manifestService, account: "items")
  }

  private func fileService(_ id: UUID) -> String {
    "\(servicePrefix).file.\(id.uuidString)"
  }

  private func writeFileChunk(_ data: Data, id: UUID, index: Int) throws {
    try writeData(data, service: fileService(id), account: "chunk.\(index)")
  }

  private func readFileChunk(id: UUID, index: Int) -> Data? {
    readData(service: fileService(id), account: "chunk.\(index)")
  }

  private func deleteFileChunks(id: UUID, count: Int) {
    for index in 0..<count {
      deleteData(service: fileService(id), account: "chunk.\(index)")
    }
  }

  private func query(service: String, account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: false,
    ]
  }

  private var client: SharedKeychainClient? {
    guard let group = EffectShareConstants.keychainGroup else { return nil }
    return SharedKeychainClient(accessGroup: group)
  }

  private func readData(service: String, account: String) -> Data? {
    guard let client else { return nil }
    var request = query(service: service, account: account)
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    let (status, data) = client.copyMatching(request)
    guard status == errSecSuccess else { return nil }
    return data
  }

  private func writeData(_ data: Data, service: String, account: String) throws {
    guard let client else { throw EffectShareError.unavailable }
    let base = query(service: service, account: account)
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = client.update(base, attributes: attributes)
    if status == errSecItemNotFound {
      var addition = base
      addition.merge(attributes) { _, value in value }
      guard client.add(addition) == errSecSuccess else {
        throw EffectShareError.unavailable
      }
    } else if status != errSecSuccess {
      throw EffectShareError.unavailable
    }
  }

  private func deleteData(service: String, account: String) {
    guard let client else { return }
    _ = client.delete(query(service: service, account: account))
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
