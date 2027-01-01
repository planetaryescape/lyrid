import Foundation
import SQLite3

public struct StoredLibraryRow: Equatable, Sendable {
  public let id: String
  public let rank: Int64
  public let body: Data

  public init(id: String, rank: Int64, body: Data) {
    self.id = id
    self.rank = rank
    self.body = body
  }
}

public enum LibraryStoreSnapshot: Equatable, Sendable {
  case sqlite(userVersion: Int64, revision: Int64, rows: [StoredLibraryRow])
  case legacyJson(userVersion: Int64, revision: Int64, payload: Data)
}

public enum LibraryCommitKind: String, Equatable, Sendable {
  case migrate
  case upsert
}

public struct LibraryCommitRequest: Equatable, Sendable {
  public let kind: LibraryCommitKind
  public let expectedRevision: Int64
  public let rows: [StoredLibraryRow]

  public init(kind: LibraryCommitKind, expectedRevision: Int64, rows: [StoredLibraryRow]) {
    self.kind = kind
    self.expectedRevision = expectedRevision
    self.rows = rows
  }
}

public actor LibrarySQLiteStore {
  public enum StorageError: Error, Equatable, Sendable {
    case unavailable
    case diskFull
    case corrupt
    case unsupportedRevision
    case staleCommit
  }

  public static let maxSafeInteger: Int64 = 9_007_199_254_740_991
  public static let defaultMaxRowBytes = 16 * 1024 * 1024
  public static let defaultMaxSnapshotBytes = 64 * 1024 * 1024

  private enum SQLiteValue {
    case text(String)
    case integer(Int64)
    case blob(Data)
  }

  private enum PathKind {
    case missing
    case regular(size: Int64)
    case directory
    case other
  }

  private struct DiskFingerprint: Equatable {
    let sqlite: (UInt64?, Int64?, UInt32?)
    let legacy: (UInt64?, Int64?, Date?)

    static func == (lhs: DiskFingerprint, rhs: DiskFingerprint) -> Bool {
      lhs.sqlite == rhs.sqlite && lhs.legacy == rhs.legacy
    }
  }

  public let maxRowBytes: Int
  public let maxSnapshotBytes: Int

  private let directory: URL
  private let maxPageCount: Int?
  private var currentRevision: Int64 = 0
  private var hasOpenedCleanly = false
  private var lastReadFailure: StorageError?
  private var observedDiskFingerprint: DiskFingerprint?

  public init() throws(StorageError) {
    guard let base = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask
    ).first
    else { throw StorageError.unavailable }
    self.directory = base
      .appendingPathComponent("LyridEffect", isDirectory: true)
      .appendingPathComponent("Library", isDirectory: true)
    self.maxRowBytes = Self.defaultMaxRowBytes
    self.maxSnapshotBytes = Self.defaultMaxSnapshotBytes
    self.maxPageCount = nil
  }

  public init(
    directory: URL,
    maxRowBytes: Int = defaultMaxRowBytes,
    maxSnapshotBytes: Int = defaultMaxSnapshotBytes,
    maxPageCount: Int? = nil
  ) {
    self.directory = directory
    self.maxRowBytes = max(1, min(maxRowBytes, Int(Int32.max)))
    self.maxSnapshotBytes = max(1, maxSnapshotBytes)
    self.maxPageCount = maxPageCount
  }

  private static func isValidStoryID(_ id: String) -> Bool {
    id.utf8.count == 36 && UUID(uuidString: id) != nil
  }

  private static func isCanonicalStoryID(_ id: String) -> Bool {
    id.utf8.count == 36 && UUID(uuidString: id)?.uuidString == id
  }

  private var sqliteURL: URL {
    directory.appendingPathComponent("Library.sqlite", isDirectory: false)
  }

  private var legacyJSONURL: URL {
    directory.appendingPathComponent("Library.json", isDirectory: false)
  }

  public func read() throws(StorageError) -> LibraryStoreSnapshot {
    do throws(StorageError) {
      let snapshot = try performRead()
      let diskFingerprint = captureDiskFingerprint()
      if let previous = observedDiskFingerprint, previous != diskFingerprint {
        guard currentRevision < Self.maxSafeInteger else {
          throw StorageError.unavailable
        }
        currentRevision += 1
      }
      observedDiskFingerprint = diskFingerprint
      hasOpenedCleanly = true
      lastReadFailure = nil
      switch snapshot {
      case .sqlite(let userVersion, _, let rows):
        return .sqlite(userVersion: userVersion, revision: currentRevision, rows: rows)
      case .legacyJson(let userVersion, _, let payload):
        return .legacyJson(userVersion: userVersion, revision: currentRevision, payload: payload)
      }
    } catch {
      hasOpenedCleanly = false
      lastReadFailure = error
      throw error
    }
  }

  public func commit(_ request: LibraryCommitRequest) throws(StorageError) -> Int64 {
    try validateCommitRequest(request)

    if let failure = lastReadFailure {
      throw failure
    }
    guard hasOpenedCleanly, request.expectedRevision == currentRevision else {
      throw StorageError.staleCommit
    }
    guard currentRevision < Self.maxSafeInteger else {
      throw StorageError.unavailable
    }

    do throws(StorageError) {
      try performCommit(request)
    } catch {
      if error == .corrupt || error == .unsupportedRevision {
        hasOpenedCleanly = false
        lastReadFailure = error
      } else if error == .staleCommit {
        if currentRevision < Self.maxSafeInteger {
          currentRevision += 1
        }
        observedDiskFingerprint = captureDiskFingerprint()
      }
      throw error
    }

    currentRevision += 1
    observedDiskFingerprint = captureDiskFingerprint()
    return currentRevision
  }

  private func performRead() throws(StorageError) -> LibraryStoreSnapshot {
    switch try inspectItem(at: directory) {
    case .missing:
      return .sqlite(userVersion: 0, revision: currentRevision, rows: [])
    case .directory:
      break
    case .regular, .other:
      throw StorageError.corrupt
    }

    switch try inspectItem(at: sqliteURL) {
    case .missing:
      return try readLegacyOrEmptySnapshot()
    case .directory, .other:
      throw StorageError.corrupt
    case .regular:
      try ensureSidecarsAreRegularOrMissing()
    }

    var database: OpaquePointer?
    let openStatus = sqlite3_open_v2(sqliteURL.path, &database, SQLITE_OPEN_READONLY, nil)
    defer { sqlite3_close_v2(database) }
    guard openStatus == SQLITE_OK, let database else {
      throw Self.classifySQLiteError(code: openStatus, database: database)
    }

    let version = try readUserVersion(database)
    guard version == 0 || version == 1 else {
      throw StorageError.unsupportedRevision
    }
    var checkMessages: [String] = []
    try query(database, "PRAGMA quick_check(1)") { stmt throws(StorageError) in
      guard let text = Self.columnString(stmt, index: 0) else {
        throw StorageError.corrupt
      }
      checkMessages.append(text)
    }
    guard checkMessages == ["ok"] else {
      throw StorageError.corrupt
    }

    if version == 0 {
      if try storiesTableExists(database) {
        throw StorageError.corrupt
      }
      return try readLegacyOrEmptySnapshot()
    }

    try validateStoriesSchema(database)
    let rows = try readRows(database)
    return .sqlite(userVersion: 1, revision: currentRevision, rows: rows)
  }

  private func performCommit(_ request: LibraryCommitRequest) throws(StorageError) {
    let openFlags: Int32
    var createdNewDatabase = false
    switch request.kind {
    case .migrate:
      if let previous = observedDiskFingerprint, previous != captureDiskFingerprint() {
        throw StorageError.staleCommit
      }
      switch try inspectItem(at: directory) {
      case .missing:
        do {
          try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
          )
        } catch {
          throw StorageError.unavailable
        }
      case .directory:
        break
      case .regular, .other:
        throw StorageError.corrupt
      }

      switch try inspectItem(at: sqliteURL) {
      case .missing:
        createdNewDatabase = true
      case .regular:
        break
      case .directory, .other:
        throw StorageError.corrupt
      }
      try ensureSidecarsAreRegularOrMissing()
      openFlags =
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
        | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION

    case .upsert:
      guard case .directory = try inspectItem(at: directory),
        case .regular = try inspectItem(at: sqliteURL)
      else { throw StorageError.corrupt }
      try ensureSidecarsAreRegularOrMissing()
      openFlags =
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
    }

    var committed = false
    defer {
      if createdNewDatabase && !committed {
        try? FileManager.default.removeItem(at: sqliteURL)
      }
    }

    var database: OpaquePointer?
    let openStatus = sqlite3_open_v2(sqliteURL.path, &database, openFlags, nil)
    defer { sqlite3_close_v2(database) }
    guard openStatus == SQLITE_OK, let database else {
      throw Self.classifySQLiteError(code: openStatus, database: database)
    }

    try execute(database, "PRAGMA secure_delete = ON")
    try execute(database, "PRAGMA busy_timeout = 5000")
    if let maxPageCount, maxPageCount > 0 {
      try execute(database, "PRAGMA max_page_count = \(maxPageCount)")
    }

    try transaction(database) { () throws(StorageError) in
      if request.kind == .upsert, let previous = observedDiskFingerprint,
        previous.sqlite != captureDiskFingerprint().sqlite
      {
        throw StorageError.staleCommit
      }

      let version = try readUserVersion(database)
      guard version == 0 || version == 1 else {
        throw StorageError.unsupportedRevision
      }

      switch request.kind {
      case .migrate:
        guard version == 0, !(try storiesTableExists(database)) else {
          throw StorageError.corrupt
        }
        try execute(
          database,
          "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL)"
        )
        for row in request.rows {
          try execute(
            database,
            "INSERT INTO stories (id, rank, body) VALUES (?, ?, ?)",
            [.text(row.id), .integer(row.rank), .blob(row.body)]
          )
        }
        let readBack = try readRows(database)
        let expectedByID = Dictionary(uniqueKeysWithValues: request.rows.map { ($0.id, $0) })
        guard readBack.count == expectedByID.count,
          readBack.allSatisfy({ expectedByID[$0.id] == $0 })
        else { throw StorageError.corrupt }
        try execute(database, "PRAGMA user_version = 1")

      case .upsert:
        guard version == 1 else {
          throw StorageError.corrupt
        }
        try validateStoriesSchema(database)
        for row in request.rows {
          var matchedExisting = false
          try query(
            database,
            "SELECT id FROM stories WHERE lower(id) = ?",
            [.text(row.id.lowercased())]
          ) { stmt throws(StorageError) in
            guard !matchedExisting, Self.columnString(stmt, index: 0) == row.id else {
              throw StorageError.corrupt
            }
            matchedExisting = true
          }
          guard matchedExisting || Self.isCanonicalStoryID(row.id) else {
            throw StorageError.corrupt
          }
          try execute(
            database,
            """
            INSERT INTO stories (id, rank, body) VALUES (?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET rank = excluded.rank, body = excluded.body
            """,
            [.text(row.id), .integer(row.rank), .blob(row.body)]
          )
        }
      }
    }
    committed = true
  }

  private func validateCommitRequest(_ request: LibraryCommitRequest) throws(StorageError) {
    guard (0...Self.maxSafeInteger).contains(request.expectedRevision) else {
      throw StorageError.corrupt
    }
    var seenIDs = Set<String>()
    var totalBytes = 0
    for row in request.rows {
      let validID =
        request.kind == .migrate
        ? Self.isCanonicalStoryID(row.id)
        : Self.isValidStoryID(row.id)
      guard validID,
        seenIDs.insert(row.id.lowercased()).inserted,
        (-Self.maxSafeInteger...Self.maxSafeInteger).contains(row.rank),
        row.body.count > 0,
        row.body.count <= maxRowBytes
      else { throw StorageError.corrupt }
      totalBytes += row.body.count
      guard totalBytes <= maxSnapshotBytes else {
        throw StorageError.corrupt
      }
    }
  }

  private func readLegacyOrEmptySnapshot() throws(StorageError) -> LibraryStoreSnapshot {
    switch try inspectItem(at: legacyJSONURL) {
    case .missing:
      return .sqlite(userVersion: 0, revision: currentRevision, rows: [])
    case .directory, .other:
      throw StorageError.corrupt
    case .regular(let size):
      guard size >= 0, size <= Int64(maxSnapshotBytes) else {
        throw StorageError.corrupt
      }
      let data: Data
      do {
        data = try Data(contentsOf: legacyJSONURL)
      } catch {
        throw StorageError.unavailable
      }
      guard data.count <= maxSnapshotBytes else {
        throw StorageError.corrupt
      }
      return .legacyJson(userVersion: 0, revision: currentRevision, payload: data)
    }
  }

  private func ensureSidecarsAreRegularOrMissing() throws(StorageError) {
    for name in ["Library.sqlite-journal", "Library.sqlite-wal", "Library.sqlite-shm"] {
      let url = directory.appendingPathComponent(name, isDirectory: false)
      switch try inspectItem(at: url) {
      case .missing, .regular:
        break
      case .directory, .other:
        throw StorageError.corrupt
      }
    }
  }

  private func captureDiskFingerprint() -> DiskFingerprint {
    let fileManager = FileManager.default
    var sqlite: (UInt64?, Int64?, UInt32?) = (nil, nil, nil)
    if let attrs = try? fileManager.attributesOfItem(atPath: sqliteURL.path),
      (attrs[.type] as? FileAttributeType) == .typeRegular
    {
      let size = (attrs[.size] as? NSNumber)?.int64Value
      var changeCounter: UInt32?
      if let size, size >= 28, let handle = try? FileHandle(forReadingFrom: sqliteURL) {
        defer { try? handle.close() }
        if let header = try? handle.read(upToCount: 28), header.count == 28 {
          changeCounter =
            (UInt32(header[24]) << 24)
            | (UInt32(header[25]) << 16)
            | (UInt32(header[26]) << 8)
            | UInt32(header[27])
        }
      }
      sqlite = ((attrs[.systemFileNumber] as? NSNumber)?.uint64Value, size, changeCounter)
    }

    var legacy: (UInt64?, Int64?, Date?) = (nil, nil, nil)
    if let attrs = try? fileManager.attributesOfItem(atPath: legacyJSONURL.path),
      (attrs[.type] as? FileAttributeType) == .typeRegular
    {
      legacy = (
        (attrs[.systemFileNumber] as? NSNumber)?.uint64Value,
        (attrs[.size] as? NSNumber)?.int64Value,
        attrs[.modificationDate] as? Date
      )
    }

    return DiskFingerprint(sqlite: sqlite, legacy: legacy)
  }

  private func inspectItem(at url: URL) throws(StorageError) -> PathKind {
    let attributes: [FileAttributeKey: Any]
    do {
      attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    } catch {
      if Self.isMissingFileError(error) {
        return .missing
      }
      throw StorageError.unavailable
    }

    guard let fileType = attributes[.type] as? FileAttributeType else {
      return .other
    }
    switch fileType {
    case .typeRegular:
      return .regular(size: (attributes[.size] as? NSNumber)?.int64Value ?? 0)
    case .typeDirectory:
      return .directory
    default:
      return .other
    }
  }

  private func readUserVersion(_ database: OpaquePointer) throws(StorageError) -> Int64 {
    var version: Int64?
    try query(database, "PRAGMA user_version") { stmt in
      version = sqlite3_column_int64(stmt, 0)
    }
    guard let version else { throw StorageError.corrupt }
    return version
  }

  private func storiesTableExists(_ database: OpaquePointer) throws(StorageError) -> Bool {
    var exists = false
    try query(
      database,
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stories' LIMIT 1"
    ) { _ in
      exists = true
    }
    return exists
  }

  private func validateStoriesSchema(_ database: OpaquePointer) throws(StorageError) {
    var columns: [(String, String, Int64, Int64)] = []
    try query(database, "PRAGMA table_info(stories)") { stmt throws(StorageError) in
      guard
        let name = Self.columnString(stmt, index: 1),
        let type = Self.columnString(stmt, index: 2)
      else { throw StorageError.corrupt }
      columns.append(
        (name, type.uppercased(), sqlite3_column_int64(stmt, 3), sqlite3_column_int64(stmt, 5))
      )
    }
    let expected: [(String, String, Int64, Int64)] = [
      ("id", "TEXT", 1, 1),
      ("rank", "INTEGER", 1, 0),
      ("body", "BLOB", 1, 0),
    ]
    guard columns.elementsEqual(expected, by: { $0 == $1 }) else {
      throw StorageError.corrupt
    }
  }

  private func readRows(_ database: OpaquePointer) throws(StorageError) -> [StoredLibraryRow] {
    var rows: [StoredLibraryRow] = []
    var seenIDs = Set<String>()
    var totalBytes = 0
    try query(database, "SELECT id, rank, body FROM stories ORDER BY rank DESC") {
      stmt throws(StorageError) in
      guard
        let id = Self.columnString(stmt, index: 0),
        Self.isValidStoryID(id),
        seenIDs.insert(id.lowercased()).inserted,
        sqlite3_column_type(stmt, 1) == SQLITE_INTEGER
      else { throw StorageError.corrupt }

      let rank = sqlite3_column_int64(stmt, 1)
      guard (-Self.maxSafeInteger...Self.maxSafeInteger).contains(rank),
        sqlite3_column_type(stmt, 2) == SQLITE_BLOB
      else { throw StorageError.corrupt }

      let rawBlob = sqlite3_column_blob(stmt, 2)
      let byteCount = Int(sqlite3_column_bytes(stmt, 2))
      guard let rawBlob, byteCount > 0, byteCount <= maxRowBytes else {
        throw StorageError.corrupt
      }
      totalBytes += byteCount
      guard totalBytes <= maxSnapshotBytes else {
        throw StorageError.corrupt
      }

      rows.append(
        StoredLibraryRow(id: id, rank: rank, body: Data(bytes: rawBlob, count: byteCount))
      )
    }
    return rows
  }

  private func transaction(
    _ database: OpaquePointer,
    _ work: () throws(StorageError) -> Void
  ) throws(StorageError) {
    try execute(database, "BEGIN IMMEDIATE")
    do throws(StorageError) {
      try work()
      try execute(database, "COMMIT")
    } catch {
      _ = try? execute(database, "ROLLBACK")
      throw error
    }
  }

  private func execute(
    _ database: OpaquePointer,
    _ sql: String,
    _ values: [SQLiteValue] = []
  ) throws(StorageError) {
    try query(database, sql, values) { _ in }
  }

  private func query(
    _ database: OpaquePointer,
    _ sql: String,
    _ values: [SQLiteValue] = [],
    row: (OpaquePointer) throws(StorageError) -> Void
  ) throws(StorageError) {
    var prepared: OpaquePointer?
    let prepareStatus = sqlite3_prepare_v2(database, sql, -1, &prepared, nil)
    guard prepareStatus == SQLITE_OK, let prepared else {
      throw Self.classifySQLiteError(code: prepareStatus, database: database)
    }
    defer { sqlite3_finalize(prepared) }

    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (offset, value) in values.enumerated() {
      let index = Int32(offset + 1)
      let bindStatus: Int32
      switch value {
      case .text(let text):
        bindStatus = sqlite3_bind_text(prepared, index, text, -1, transient)
      case .integer(let number):
        bindStatus = sqlite3_bind_int64(prepared, index, number)
      case .blob(let data):
        bindStatus = data.withUnsafeBytes {
          sqlite3_bind_blob(prepared, index, $0.baseAddress, Int32($0.count), transient)
        }
      }
      guard bindStatus == SQLITE_OK else {
        throw Self.classifySQLiteError(code: bindStatus, database: database)
      }
    }

    while true {
      let stepStatus = sqlite3_step(prepared)
      switch stepStatus {
      case SQLITE_ROW:
        try row(prepared)
      case SQLITE_DONE:
        return
      default:
        throw Self.classifySQLiteError(code: stepStatus, database: database)
      }
    }
  }

  private static func columnString(_ stmt: OpaquePointer, index: Int32) -> String? {
    guard sqlite3_column_type(stmt, index) == SQLITE_TEXT,
      let rawText = sqlite3_column_text(stmt, index)
    else { return nil }
    let byteCount = Int(sqlite3_column_bytes(stmt, index))
    guard byteCount >= 0 else { return nil }
    return String(
      bytes: UnsafeBufferPointer(start: rawText, count: byteCount),
      encoding: .utf8
    )
  }

  private static func classifySQLiteError(
    code: Int32,
    database: OpaquePointer?
  ) -> StorageError {
    let primary = code & 0xFF
    if primary == SQLITE_FULL {
      return .diskFull
    }
    if let database {
      let sysErrno = sqlite3_system_errno(database)
      if sysErrno == ENOSPC || sysErrno == EDQUOT {
        return .diskFull
      }
    }
    switch primary {
    case SQLITE_CORRUPT, SQLITE_NOTADB, SQLITE_FORMAT:
      return .corrupt
    default:
      return .unavailable
    }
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
