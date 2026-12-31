import CryptoKit
import Foundation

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

public actor OfflineReaderSnapshotStore {
  public enum StorageError: Error, Equatable, Sendable {
    case invalidOwnership
    case corrupt
    case unavailable
  }

  public static let maxSnapshotBytes = 16_384
  public static let maxSafeTimestampMs: Int64 = 9_007_199_254_740_991

  private static let handlePrefix = "server:"
  private static let maxOriginLength = 2_048
  private static let strictLoopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1"]
  private static let snapshotKeys: Set<String> = [
    "serverOrigin", "sessionHandle", "readerId", "isOwner", "lastVerifiedAtMs",
  ]

  private let directory: URL

  public init() throws(StorageError) {
    guard let base = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask
    ).first
    else { throw StorageError.unavailable }
    self.directory = base
      .appendingPathComponent("LyridEffect", isDirectory: true)
      .appendingPathComponent("OfflineReaderSnapshots", isDirectory: true)
  }

  public init(directory: URL) {
    self.directory = directory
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
    guard Self.canonicalOrigin(forSessionHandle: sessionHandle) != nil else {
      throw StorageError.invalidOwnership
    }
    let url = fileURL(for: sessionHandle)
    let fileManager = FileManager.default
    let attributes: [FileAttributeKey: Any]
    do {
      attributes = try fileManager.attributesOfItem(atPath: url.path)
    } catch {
      if Self.isMissingFileError(error) { return nil }
      throw StorageError.unavailable
    }

    guard let fileType = attributes[.type] as? FileAttributeType,
      fileType == .typeRegular
    else { throw StorageError.corrupt }

    if let size = attributes[.size] as? NSNumber, size.intValue > Self.maxSnapshotBytes {
      throw StorageError.corrupt
    }

    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      if Self.isMissingFileError(error) { return nil }
      throw StorageError.unavailable
    }

    guard data.count <= Self.maxSnapshotBytes else { throw StorageError.corrupt }
    let json: Any
    do {
      json = try JSONSerialization.jsonObject(with: data, options: [])
    } catch {
      throw StorageError.corrupt
    }
    return try Self.parseSnapshotObject(json, expectedSessionHandle: sessionHandle)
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

    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(snapshot), data.count <= Self.maxSnapshotBytes else {
      throw StorageError.corrupt
    }

    let fileManager = FileManager.default
    let url = fileURL(for: sessionHandle)
    if let attrs = try? fileManager.attributesOfItem(atPath: url.path),
      (attrs[.type] as? FileAttributeType) == .typeDirectory
    {
      throw StorageError.corrupt
    }

    do {
      try fileManager.createDirectory(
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
    } catch {
      throw StorageError.unavailable
    }
  }

  public func clear(sessionHandle: String) throws(StorageError) {
    guard Self.canonicalOrigin(forSessionHandle: sessionHandle) != nil else {
      throw StorageError.invalidOwnership
    }
    let url = fileURL(for: sessionHandle)
    let fileManager = FileManager.default
    let attributes: [FileAttributeKey: Any]
    do {
      attributes = try fileManager.attributesOfItem(atPath: url.path)
    } catch {
      if Self.isMissingFileError(error) { return }
      throw StorageError.unavailable
    }
    guard let fileType = attributes[.type] as? FileAttributeType,
      fileType == .typeRegular || fileType == .typeSymbolicLink
    else { throw StorageError.corrupt }

    do {
      try fileManager.removeItem(at: url)
    } catch {
      if Self.isMissingFileError(error) { return }
      throw StorageError.unavailable
    }
  }

  public nonisolated func fileURL(for sessionHandle: String) -> URL {
    let digest = SHA256.hash(data: Data(sessionHandle.utf8))
    let name = digest.map { String(format: "%02x", $0) }.joined()
    return directory.appendingPathComponent("\(name).json", isDirectory: false)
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
