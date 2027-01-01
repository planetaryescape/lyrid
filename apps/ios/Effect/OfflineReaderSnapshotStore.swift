import CryptoKit
import Foundation
import Security

public struct OfflineReaderSnapshotRecord: Encodable, Equatable, Sendable {
  public let serverOrigin: String
  public let sessionHandle: String
  public let readerId: String
  public let isOwner: Bool
  public let lastVerifiedAtMs: Int64

  public init(
    serverOrigin: String,
    sessionHandle: String,
    readerId: String,
    isOwner: Bool,
    lastVerifiedAtMs: Int64
  ) {
    self.serverOrigin = serverOrigin
    self.sessionHandle = sessionHandle
    self.readerId = readerId
    self.isOwner = isOwner
    self.lastVerifiedAtMs = lastVerifiedAtMs
  }
}

public enum OfflineReaderReadOutcome: Equatable, Sendable {
  case none
  case snapshot(OfflineReaderSnapshotRecord)
  case invalidated
}

public enum OfflineReaderFileKind: Equatable, Sendable {
  case regular
  case symbolicLink
  case directory
  case other
}

public struct OfflineReaderFileMetadata: Equatable, Sendable {
  public let kind: OfflineReaderFileKind
  public let size: Int64

  public init(kind: OfflineReaderFileKind, size: Int64) {
    self.kind = kind
    self.size = size
  }
}

public protocol OfflineReaderFileSystem: Sendable {
  func metadata(at url: URL) throws -> OfflineReaderFileMetadata
  func readData(at url: URL) throws -> Data
  func writeProtectedAtomic(_ data: Data, to url: URL, creatingDirectory directory: URL) throws
  func renameItem(from source: URL, to destination: URL) throws
  func removeItem(at url: URL) throws
}

public protocol OfflineReaderKeychainClient: Sendable {
  func copyMatching(service: String, account: String) -> (status: OSStatus, data: Data?)
  func add(service: String, account: String, data: Data) -> OSStatus
  func update(service: String, account: String, data: Data) -> OSStatus
  func delete(service: String, account: String) -> OSStatus
}

private struct SystemOfflineReaderFileSystem: OfflineReaderFileSystem {
  func metadata(at url: URL) throws -> OfflineReaderFileMetadata {
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    let size = (attributes[.size] as? NSNumber)?.int64Value ?? 0
    guard let rawType = attributes[.type] as? FileAttributeType else {
      return OfflineReaderFileMetadata(kind: .other, size: size)
    }
    let kind: OfflineReaderFileKind
    switch rawType {
    case .typeRegular:
      kind = .regular
    case .typeSymbolicLink:
      kind = .symbolicLink
    case .typeDirectory:
      kind = .directory
    default:
      kind = .other
    }
    return OfflineReaderFileMetadata(kind: kind, size: size)
  }

  func readData(at url: URL) throws -> Data {
    try Data(contentsOf: url)
  }

  func writeProtectedAtomic(_ data: Data, to url: URL, creatingDirectory directory: URL) throws {
    try FileManager.default.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    )
    var backupValues = URLResourceValues()
    backupValues.isExcludedFromBackup = true
    var dirURL = directory
    try dirURL.setResourceValues(backupValues)

    try data.write(to: url, options: [.atomic, .completeFileProtection])
    var targetURL = url
    try targetURL.setResourceValues(backupValues)
  }

  func renameItem(from source: URL, to destination: URL) throws {
    guard Darwin.rename(source.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  func removeItem(at url: URL) throws {
    try FileManager.default.removeItem(at: url)
  }
}

private struct SystemOfflineReaderKeychainClient: OfflineReaderKeychainClient {
  func copyMatching(service: String, account: String) -> (status: OSStatus, data: Data?) {
    var query = baseQuery(service: service, account: account)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    return (status, result as? Data)
  }

  func add(service: String, account: String, data: Data) -> OSStatus {
    var item = baseQuery(service: service, account: account)
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    return SecItemAdd(item as CFDictionary, nil)
  }

  func update(service: String, account: String, data: Data) -> OSStatus {
    let query = baseQuery(service: service, account: account)
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    return SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
  }

  func delete(service: String, account: String) -> OSStatus {
    SecItemDelete(baseQuery(service: service, account: account) as CFDictionary)
  }

  private func baseQuery(service: String, account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrSynchronizable as String: false,
    ]
  }
}

public actor OfflineReaderSnapshotStore {
  public enum StorageError: Error, Equatable, Sendable {
    case invalidOwnership
    case corrupt
    case unavailable
  }

  private enum MarkerReadState: Equatable {
    case absent
    case pending
    case corrupt
    case unavailable
  }

  private struct MarkerRecord: Encodable {
    let version: Int
    let state: String
    let serverOrigin: String
    let sessionHandle: String
  }

  private struct KeychainScope: Encodable {
    let serverOrigin: String
    let sessionHandle: String
  }

  public static let maxSnapshotBytes = 16_384
  public static let maxSafeTimestampMs: Int64 = 9_007_199_254_740_991
  public static let defaultInvalidationKeychainService =
    "xyz.planetaryescape.lyrid.effectui.offline-reader-invalidation.v1"

  private static let handlePrefix = "server:"
  private static let maxOriginLength = 2_048
  private static let strictLoopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1"]
  private static let snapshotKeys: Set<String> = [
    "serverOrigin", "sessionHandle", "readerId", "isOwner", "lastVerifiedAtMs",
  ]
  private static let markerKeys: Set<String> = [
    "version", "state", "serverOrigin", "sessionHandle",
  ]
  private static let markerVersion = 1
  private static let markerStatePending = "pending"
  private static let markerStateCleared = "cleared"

  private let directory: URL
  private let fileSystem: any OfflineReaderFileSystem
  private let keychain: any OfflineReaderKeychainClient

  public init() throws(StorageError) {
    guard let base = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask
    ).first
    else { throw StorageError.unavailable }
    self.directory = base
      .appendingPathComponent("LyridEffect", isDirectory: true)
      .appendingPathComponent("OfflineReaderSnapshots", isDirectory: true)
    self.fileSystem = SystemOfflineReaderFileSystem()
    self.keychain = SystemOfflineReaderKeychainClient()
  }

  public init(
    directory: URL,
    fileSystem: (any OfflineReaderFileSystem)? = nil,
    keychain: (any OfflineReaderKeychainClient)? = nil
  ) {
    self.directory = directory
    self.fileSystem = fileSystem ?? SystemOfflineReaderFileSystem()
    self.keychain = keychain ?? SystemOfflineReaderKeychainClient()
  }

  public static func canonicalOrigin(forSessionHandle sessionHandle: String) -> String? {
    guard sessionHandle.hasPrefix(handlePrefix) else { return nil }
    let origin = String(sessionHandle.dropFirst(handlePrefix.count))
    return isCanonicalServerOrigin(origin) ? origin : nil
  }

  public static func isCanonicalServerOrigin(_ origin: String) -> Bool {
    guard !origin.isEmpty, origin.count <= maxOriginLength,
      let components = URLComponents(string: origin),
      let scheme = components.scheme,
      scheme == "https" || scheme == "http",
      let host = components.host,
      !host.isEmpty
    else { return false }
    let bareHost =
      host.hasPrefix("[") && host.hasSuffix("]")
      ? String(host.dropFirst().dropLast()) : host
    let isIPv6 = bareHost.contains(":")
    guard !bareHost.isEmpty else { return false }
    let hostBytesValid =
      isIPv6
      ? bareHost.utf8.allSatisfy {
        ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66)
          || $0 == 0x3A || $0 == 0x2E
      }
      : bareHost.utf8.allSatisfy {
        ($0 >= 0x61 && $0 <= 0x7A) || ($0 >= 0x30 && $0 <= 0x39)
          || $0 == 0x2E || $0 == 0x2D
      }
    guard hostBytesValid,
      !bareHost.hasPrefix("."),
      !bareHost.hasSuffix("."),
      !bareHost.contains(".."),
      !bareHost.hasSuffix(".convex.cloud"),
      !bareHost.hasSuffix(".convex.site")
    else { return false }
    if scheme == "http" && !strictLoopbackHosts.contains(bareHost) {
      return false
    }
    let defaultPort = scheme == "https" ? 443 : 80
    if let port = components.port {
      guard (1...65_535).contains(port), port != defaultPort else { return false }
    }
    let formattedHost = isIPv6 ? "[\(bareHost)]" : bareHost
    let reconstructed =
      components.port.map { "\(scheme)://\(formattedHost):\($0)" }
      ?? "\(scheme)://\(formattedHost)"
    return reconstructed == origin
  }

  public static func parseSnapshotObject(
    _ object: Any,
    expectedSessionHandle: String
  ) throws(StorageError) -> OfflineReaderSnapshotRecord {
    guard let expectedOrigin = canonicalOrigin(forSessionHandle: expectedSessionHandle) else {
      throw StorageError.invalidOwnership
    }
    guard
      let fields = object as? [String: Any],
      fields.count == snapshotKeys.count,
      Set(fields.keys) == snapshotKeys,
      let serverOrigin = fields["serverOrigin"] as? String,
      let sessionHandle = fields["sessionHandle"] as? String,
      let readerId = fields["readerId"] as? String,
      !readerId.isEmpty,
      let rawOwner = fields["isOwner"] as? NSNumber,
      CFGetTypeID(rawOwner) == CFBooleanGetTypeID(),
      let lastVerifiedAtMs = parseTimestamp(fields["lastVerifiedAtMs"]),
      sessionHandle == expectedSessionHandle,
      serverOrigin == expectedOrigin
    else { throw StorageError.corrupt }

    return OfflineReaderSnapshotRecord(
      serverOrigin: serverOrigin,
      sessionHandle: sessionHandle,
      readerId: readerId,
      isOwner: rawOwner.boolValue,
      lastVerifiedAtMs: lastVerifiedAtMs
    )
  }

  public func read(sessionHandle: String) throws(StorageError) -> OfflineReaderSnapshotRecord? {
    switch try readState(sessionHandle: sessionHandle) {
    case .snapshot(let snapshot):
      return snapshot
    case .none, .invalidated:
      return nil
    }
  }

  public func readState(sessionHandle: String) throws(StorageError) -> OfflineReaderReadOutcome {
    guard let expectedOrigin = Self.canonicalOrigin(forSessionHandle: sessionHandle) else {
      throw StorageError.invalidOwnership
    }

    let markerStates = [
      readKeychainMarker(origin: expectedOrigin, sessionHandle: sessionHandle),
      readFileMarker(origin: expectedOrigin, sessionHandle: sessionHandle),
      readInvalidatedFile(for: sessionHandle),
    ]
    if markerStates.contains(.pending) {
      return .invalidated
    }
    if markerStates.contains(.unavailable) {
      throw StorageError.unavailable
    }
    if markerStates.contains(.corrupt) {
      throw StorageError.corrupt
    }

    let url = fileURL(for: sessionHandle)
    let metadata: OfflineReaderFileMetadata
    do {
      metadata = try fileSystem.metadata(at: url)
    } catch {
      if Self.isMissingFileError(error) { return .none }
      throw StorageError.unavailable
    }

    guard metadata.kind == .regular,
      metadata.size >= 0,
      metadata.size <= Int64(Self.maxSnapshotBytes)
    else { throw StorageError.corrupt }

    let data: Data
    do {
      data = try fileSystem.readData(at: url)
    } catch {
      if Self.isMissingFileError(error) { return .none }
      throw StorageError.unavailable
    }

    guard data.count <= Self.maxSnapshotBytes else { throw StorageError.corrupt }
    let json: Any
    do {
      json = try JSONSerialization.jsonObject(with: data, options: [])
    } catch {
      throw StorageError.corrupt
    }
    return .snapshot(try Self.parseSnapshotObject(json, expectedSessionHandle: sessionHandle))
  }

  public func write(
    sessionHandle: String,
    snapshot: OfflineReaderSnapshotRecord
  ) throws(StorageError) {
    guard
      let expectedOrigin = Self.canonicalOrigin(forSessionHandle: sessionHandle),
      snapshot.sessionHandle == sessionHandle,
      snapshot.serverOrigin == expectedOrigin,
      !snapshot.readerId.isEmpty,
      (0...Self.maxSafeTimestampMs).contains(snapshot.lastVerifiedAtMs)
    else { throw StorageError.invalidOwnership }

    guard let data = Self.encodeSortedJSON(snapshot), data.count <= Self.maxSnapshotBytes else {
      throw StorageError.corrupt
    }
    let clearedData = try Self.encodeMarker(
      state: Self.markerStateCleared,
      origin: expectedOrigin,
      sessionHandle: sessionHandle
    )
    let account = try Self.keychainAccount(origin: expectedOrigin, sessionHandle: sessionHandle)

    let url = fileURL(for: sessionHandle)
    let existingMetadata: OfflineReaderFileMetadata?
    do {
      existingMetadata = try fileSystem.metadata(at: url)
    } catch {
      if Self.isMissingFileError(error) {
        existingMetadata = nil
      } else {
        throw StorageError.unavailable
      }
    }
    if let existingMetadata, existingMetadata.kind != .regular {
      throw StorageError.corrupt
    }

    do {
      try fileSystem.writeProtectedAtomic(data, to: url, creatingDirectory: directory)
    } catch {
      throw StorageError.unavailable
    }

    try removeFileIfPresent(at: invalidationMarkerURL(for: sessionHandle))
    try removeFileIfPresent(at: invalidatedFileURL(for: sessionHandle))
    try clearKeychainMarker(account: account, clearedData: clearedData)
  }

  public func invalidate(sessionHandle: String) throws(StorageError) {
    guard let expectedOrigin = Self.canonicalOrigin(forSessionHandle: sessionHandle) else {
      throw StorageError.invalidOwnership
    }
    let pendingData = try Self.encodeMarker(
      state: Self.markerStatePending,
      origin: expectedOrigin,
      sessionHandle: sessionHandle
    )
    let account = try Self.keychainAccount(origin: expectedOrigin, sessionHandle: sessionHandle)

    let keychainError = upsertKeychainMarker(account: account, data: pendingData)
    let fileMarkerError = writeFileMarker(pendingData, for: sessionHandle)
    let renameError: StorageError?
    if fileMarkerError == nil {
      try? removeFileIfPresent(at: fileURL(for: sessionHandle))
      renameError = nil
    } else {
      renameError = renameSnapshotToInvalidated(for: sessionHandle)
    }

    let errors = [keychainError, fileMarkerError, renameError].compactMap { $0 }
    if errors.contains(.unavailable) {
      throw StorageError.unavailable
    }
    if let error = errors.first {
      throw error
    }
  }

  public func clear(sessionHandle: String) throws(StorageError) {
    guard let expectedOrigin = Self.canonicalOrigin(forSessionHandle: sessionHandle) else {
      throw StorageError.invalidOwnership
    }
    let clearedData = try Self.encodeMarker(
      state: Self.markerStateCleared,
      origin: expectedOrigin,
      sessionHandle: sessionHandle
    )
    let account = try Self.keychainAccount(origin: expectedOrigin, sessionHandle: sessionHandle)

    do {
      try removeFileIfPresent(at: fileURL(for: sessionHandle))
    } catch StorageError.corrupt {
      throw StorageError.corrupt
    } catch {
      if let pendingData = try? Self.encodeMarker(
        state: Self.markerStatePending,
        origin: expectedOrigin,
        sessionHandle: sessionHandle
      ) {
        _ = upsertKeychainMarker(account: account, data: pendingData)
        if writeFileMarker(pendingData, for: sessionHandle) != nil {
          _ = renameSnapshotToInvalidated(for: sessionHandle)
        }
      }
      throw StorageError.unavailable
    }

    try removeFileIfPresent(at: invalidationMarkerURL(for: sessionHandle))
    try removeFileIfPresent(at: invalidatedFileURL(for: sessionHandle))
    try clearKeychainMarker(account: account, clearedData: clearedData)
  }

  public nonisolated func fileURL(for sessionHandle: String) -> URL {
    directory.appendingPathComponent(
      "\(hashedBasename(for: sessionHandle)).json",
      isDirectory: false
    )
  }

  public nonisolated func invalidationMarkerURL(for sessionHandle: String) -> URL {
    directory.appendingPathComponent(
      "\(hashedBasename(for: sessionHandle)).invalidation.json",
      isDirectory: false
    )
  }

  public nonisolated func invalidatedFileURL(for sessionHandle: String) -> URL {
    directory.appendingPathComponent(
      "\(hashedBasename(for: sessionHandle)).invalidated.json",
      isDirectory: false
    )
  }

  private nonisolated func hashedBasename(for sessionHandle: String) -> String {
    let digest = SHA256.hash(data: Data(sessionHandle.utf8))
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  private func readKeychainMarker(
    origin: String,
    sessionHandle: String
  ) -> MarkerReadState {
    guard let account = try? Self.keychainAccount(origin: origin, sessionHandle: sessionHandle)
    else { return .corrupt }
    let reply = keychain.copyMatching(
      service: Self.defaultInvalidationKeychainService,
      account: account
    )
    if reply.status == errSecItemNotFound { return .absent }
    guard reply.status == errSecSuccess else { return .unavailable }
    guard let data = reply.data else { return .corrupt }
    return Self.parseMarkerData(
      data,
      expectedOrigin: origin,
      expectedSessionHandle: sessionHandle,
      allowCleared: true
    )
  }

  private func readFileMarker(
    origin: String,
    sessionHandle: String
  ) -> MarkerReadState {
    let url = invalidationMarkerURL(for: sessionHandle)
    let metadata: OfflineReaderFileMetadata
    do {
      metadata = try fileSystem.metadata(at: url)
    } catch {
      return Self.isMissingFileError(error) ? .absent : .unavailable
    }
    guard metadata.kind == .regular,
      metadata.size >= 0,
      metadata.size <= Int64(Self.maxSnapshotBytes)
    else { return .corrupt }

    let data: Data
    do {
      data = try fileSystem.readData(at: url)
    } catch {
      return Self.isMissingFileError(error) ? .absent : .unavailable
    }
    return Self.parseMarkerData(
      data,
      expectedOrigin: origin,
      expectedSessionHandle: sessionHandle,
      allowCleared: false
    )
  }

  private func readInvalidatedFile(for sessionHandle: String) -> MarkerReadState {
    let url = invalidatedFileURL(for: sessionHandle)
    let metadata: OfflineReaderFileMetadata
    do {
      metadata = try fileSystem.metadata(at: url)
    } catch {
      return Self.isMissingFileError(error) ? .absent : .unavailable
    }
    return metadata.kind == .regular ? .pending : .corrupt
  }

  private func renameSnapshotToInvalidated(for sessionHandle: String) -> StorageError? {
    let source = fileURL(for: sessionHandle)
    let destination = invalidatedFileURL(for: sessionHandle)
    let sourceMetadata: OfflineReaderFileMetadata
    do {
      sourceMetadata = try fileSystem.metadata(at: source)
    } catch {
      return Self.isMissingFileError(error) ? nil : .unavailable
    }
    guard sourceMetadata.kind == .regular else { return .corrupt }

    do {
      try fileSystem.renameItem(from: source, to: destination)
      return nil
    } catch {
      return Self.isMissingFileError(error) ? nil : .unavailable
    }
  }

  private func upsertKeychainMarker(account: String, data: Data) -> StorageError? {
    let service = Self.defaultInvalidationKeychainService
    let updated = keychain.update(service: service, account: account, data: data)
    if updated == errSecSuccess { return nil }
    if updated == errSecItemNotFound {
      let added = keychain.add(service: service, account: account, data: data)
      if added == errSecSuccess { return nil }
      if added == errSecDuplicateItem {
        let retried = keychain.update(service: service, account: account, data: data)
        if retried == errSecSuccess { return nil }
      }
    }
    return .unavailable
  }

  private func clearKeychainMarker(
    account: String,
    clearedData: Data
  ) throws(StorageError) {
    let service = Self.defaultInvalidationKeychainService
    let deleted = keychain.delete(service: service, account: account)
    if deleted == errSecSuccess || deleted == errSecItemNotFound { return }
    let updated = keychain.update(service: service, account: account, data: clearedData)
    if updated == errSecSuccess || updated == errSecItemNotFound { return }
    throw StorageError.unavailable
  }

  private func writeFileMarker(_ data: Data, for sessionHandle: String) -> StorageError? {
    let url = invalidationMarkerURL(for: sessionHandle)
    do {
      let metadata = try fileSystem.metadata(at: url)
      guard metadata.kind == .regular else { return .corrupt }
    } catch {
      if !Self.isMissingFileError(error) { return .unavailable }
    }
    do {
      try fileSystem.writeProtectedAtomic(data, to: url, creatingDirectory: directory)
      return nil
    } catch {
      return .unavailable
    }
  }

  private func removeFileIfPresent(at url: URL) throws(StorageError) {
    let metadata: OfflineReaderFileMetadata
    do {
      metadata = try fileSystem.metadata(at: url)
    } catch {
      if Self.isMissingFileError(error) { return }
      throw StorageError.unavailable
    }
    guard metadata.kind == .regular || metadata.kind == .symbolicLink else {
      throw StorageError.corrupt
    }
    do {
      try fileSystem.removeItem(at: url)
    } catch {
      if Self.isMissingFileError(error) { return }
      throw StorageError.unavailable
    }
  }

  private static func encodeSortedJSON<T: Encodable>(_ value: T) -> Data? {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return try? encoder.encode(value)
  }

  private static func encodeMarker(
    state: String,
    origin: String,
    sessionHandle: String
  ) throws(StorageError) -> Data {
    guard
      let data = encodeSortedJSON(
        MarkerRecord(
          version: markerVersion,
          state: state,
          serverOrigin: origin,
          sessionHandle: sessionHandle
        )
      ),
      data.count <= maxSnapshotBytes
    else { throw StorageError.corrupt }
    return data
  }

  private static func keychainAccount(
    origin: String,
    sessionHandle: String
  ) throws(StorageError) -> String {
    guard
      let encoded = encodeSortedJSON(
        KeychainScope(serverOrigin: origin, sessionHandle: sessionHandle)
      )
    else { throw StorageError.corrupt }
    return encoded.base64EncodedString()
  }

  private static func parseMarkerData(
    _ data: Data,
    expectedOrigin: String,
    expectedSessionHandle: String,
    allowCleared: Bool
  ) -> MarkerReadState {
    guard data.count <= maxSnapshotBytes,
      let json = try? JSONSerialization.jsonObject(with: data, options: []),
      let fields = json as? [String: Any],
      fields.count == markerKeys.count,
      Set(fields.keys) == markerKeys,
      let rawVersion = fields["version"] as? NSNumber,
      CFGetTypeID(rawVersion) != CFBooleanGetTypeID(),
      rawVersion.doubleValue == Double(markerVersion),
      let state = fields["state"] as? String,
      let serverOrigin = fields["serverOrigin"] as? String,
      let sessionHandle = fields["sessionHandle"] as? String,
      serverOrigin == expectedOrigin,
      sessionHandle == expectedSessionHandle
    else { return .corrupt }

    switch state {
    case markerStatePending:
      return .pending
    case markerStateCleared where allowCleared:
      return .absent
    default:
      return .corrupt
    }
  }

  private static func parseTimestamp(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let doubleValue = number.doubleValue
    guard doubleValue.isFinite,
      doubleValue >= 0,
      doubleValue <= Double(maxSafeTimestampMs),
      doubleValue.rounded(.towardZero) == doubleValue
    else { return nil }
    return Int64(doubleValue)
  }

  private static func isMissingFileError(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain,
      nsError.code == NSFileReadNoSuchFileError || nsError.code == NSFileNoSuchFileError
    {
      return true
    }
    if nsError.domain == NSPOSIXErrorDomain, nsError.code == Int(ENOENT) {
      return true
    }
    if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError {
      return isMissingFileError(underlying)
    }
    return false
  }
}
