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
  public static let defaultMaxRowCount = 50_000
  public static let defaultWALAutoCheckpointFrames = 1_000

  private static let sqliteMagic = Data("SQLite format 3\0".utf8)
  private static let rollbackJournalMagic = Data([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7])
  private static let sqliteReadonlyRecovery: Int32 = SQLITE_READONLY | (1 << 8)
  private static let sqliteReadonlyCantInit: Int32 = SQLITE_READONLY | (5 << 8)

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

  private struct SQLiteFileStamp: Equatable {
    var inode: UInt64? = nil
    var size: Int64? = nil
    var changeCounter: UInt32? = nil
    var modifiedAt: Date? = nil
  }

  private struct WALFileStamp: Equatable {
    var inode: UInt64? = nil
    var size: Int64? = nil
    var header: Data? = nil
    var validFrameCount = 0
    var lastValidFrameTail: Data? = nil
    var modifiedAt: Date? = nil
  }

  private struct LegacyFileStamp: Equatable {
    var inode: UInt64? = nil
    var size: Int64? = nil
    var modifiedAt: Date? = nil
  }

  private struct DiskFingerprint: Equatable {
    var sqlite = SQLiteFileStamp()
    var wal = WALFileStamp()
    var legacy = LegacyFileStamp()
  }

  private enum CommitFailure: Error {
    case requestRejected(StorageError)
    case externalDrift
    case transient(StorageError)
    case diskDamaged(StorageError)
  }

  public let maxRowBytes: Int
  public let maxSnapshotBytes: Int
  public let maxRowCount: Int

  private let directory: URL
  private let maxPageCount: Int?
  private let walAutoCheckpointFrames: Int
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
    self.maxRowCount = Self.defaultMaxRowCount
    self.maxPageCount = nil
    self.walAutoCheckpointFrames = Self.defaultWALAutoCheckpointFrames
  }

  public init(
    directory: URL,
    maxRowBytes: Int = defaultMaxRowBytes,
    maxSnapshotBytes: Int = defaultMaxSnapshotBytes,
    maxRowCount: Int = defaultMaxRowCount,
    maxPageCount: Int? = nil,
    walAutoCheckpointFrames: Int = defaultWALAutoCheckpointFrames
  ) {
    self.directory = directory
    self.maxRowBytes = max(1, min(maxRowBytes, Int(Int32.max)))
    self.maxSnapshotBytes = max(1, maxSnapshotBytes)
    self.maxRowCount = max(1, maxRowCount)
    self.maxPageCount = maxPageCount
    self.walAutoCheckpointFrames = max(1, walAutoCheckpointFrames)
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

  private var walURL: URL {
    directory.appendingPathComponent("Library.sqlite-wal", isDirectory: false)
  }

  private var journalURL: URL {
    directory.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
  }

  private var legacyJSONURL: URL {
    directory.appendingPathComponent("Library.json", isDirectory: false)
  }

  public func read() throws(StorageError) -> LibraryStoreSnapshot {
    do throws(StorageError) {
      let (snapshot, diskFingerprint) = try performRead()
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
    if Task.isCancelled {
      throw StorageError.unavailable
    }
    guard currentRevision < Self.maxSafeInteger else {
      throw StorageError.unavailable
    }

    let committedFingerprint: DiskFingerprint?
    do throws(CommitFailure) {
      committedFingerprint = try performCommit(request)
    } catch {
      switch error {
      case .requestRejected(let reason):
        throw reason
      case .externalDrift:
        hasOpenedCleanly = false
        throw StorageError.staleCommit
      case .transient(let reason):
        if request.kind == .migrate, observedDiskFingerprint?.sqlite.inode == nil {
          hasOpenedCleanly = false
        }
        throw reason
      case .diskDamaged(let reason):
        hasOpenedCleanly = false
        lastReadFailure = reason
        throw reason
      }
    }

    currentRevision += 1
    if let committedFingerprint {
      observedDiskFingerprint = committedFingerprint
    } else {
      hasOpenedCleanly = false
    }
    return currentRevision
  }

  private func performRead() throws(StorageError) -> (LibraryStoreSnapshot, DiskFingerprint) {
    switch try inspectItem(at: directory) {
    case .missing:
      return (.sqlite(userVersion: 0, revision: currentRevision, rows: []), DiskFingerprint())
    case .directory:
      break
    case .regular, .other:
      throw StorageError.corrupt
    }

    var sqliteKind = try inspectItem(at: sqliteURL)
    if case .missing = sqliteKind {
      for _ in 0..<4 {
        let beforeFingerprint = try captureDiskFingerprint()
        if beforeFingerprint.sqlite.inode != nil {
          break
        }
        let snapshot = try readLegacyOrEmptySnapshot()
        let afterFingerprint = try captureDiskFingerprint()
        if beforeFingerprint == afterFingerprint {
          return (snapshot, afterFingerprint)
        }
      }
      sqliteKind = try inspectItem(at: sqliteURL)
    }
    switch sqliteKind {
    case .missing:
      throw StorageError.unavailable
    case .directory, .other:
      throw StorageError.corrupt
    case .regular:
      try ensureSidecarsAreRegularOrMissing()
    }

    var recoveredOnce = false
    for _ in 0..<4 {
      var handle: OpaquePointer?
      let openStatus = sqlite3_open_v2(
        sqliteURL.path,
        &handle,
        SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW,
        nil
      )
      defer { sqlite3_close_v2(handle) }
      guard openStatus == SQLITE_OK, let database = handle else {
        throw Self.classifySQLiteError(code: openStatus, database: handle)
      }

      try execute(database, "PRAGMA busy_timeout = 5000")
      let beforeFingerprint = try captureDiskFingerprint()

      try execute(database, "BEGIN DEFERRED")
      var transactionActive = true
      defer {
        if transactionActive {
          _ = try? execute(database, "ROLLBACK")
        }
      }

      let version: Int64
      do throws(StorageError) {
        version = try readUserVersion(database)
      } catch {
        if !recoveredOnce && shouldAttemptCrashRecovery(database: database) {
          _ = try? execute(database, "ROLLBACK")
          transactionActive = false
          sqlite3_close_v2(handle)
          handle = nil
          recoveredOnce = true
          try recoverHotJournalOrWAL()
          continue
        }
        throw error
      }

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

      let snapshot: LibraryStoreSnapshot
      if version == 0 {
        if try hasAnySchemaObject(database) {
          throw StorageError.corrupt
        }
        snapshot = try readLegacyOrEmptySnapshot()
      } else {
        try validateStoriesSchema(database)
        snapshot = .sqlite(userVersion: 1, revision: currentRevision, rows: try readRows(database))
      }

      let afterFingerprint = try captureDiskFingerprint()
      if beforeFingerprint == afterFingerprint {
        return (snapshot, afterFingerprint)
      }
    }

    throw StorageError.unavailable
  }

  private func shouldAttemptCrashRecovery(database: OpaquePointer) -> Bool {
    let extended = sqlite3_extended_errcode(database)
    if extended == Self.sqliteReadonlyRecovery || extended == Self.sqliteReadonlyCantInit {
      return true
    }
    guard (extended & 0xFF) == SQLITE_READONLY else { return false }
    if case .regular(let size) = try? inspectItem(at: journalURL), size > 0 {
      return true
    }
    if case .regular(let size) = try? inspectItem(at: walURL), size > 0 {
      return true
    }
    return false
  }

  private func recoverHotJournalOrWAL() throws(StorageError) {
    try ensureSidecarsAreRegularOrMissing()

    let header = try readPrefix(at: sqliteURL, count: 100)
    if header.isEmpty || header.allSatisfy({ $0 == 0 }) {
      guard try readPrefix(at: journalURL, count: 8) == Self.rollbackJournalMagic else {
        throw StorageError.corrupt
      }
    } else {
      guard header.count == 100, header.prefix(16) == Self.sqliteMagic else {
        throw StorageError.corrupt
      }
      let headerVersion = Int32(bitPattern: Self.bigEndianUInt32(header, at: 60))
      guard headerVersion == 0 || headerVersion == 1 else {
        throw StorageError.unsupportedRevision
      }
    }

    var database: OpaquePointer?
    let flags =
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW
      | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
    let openStatus = sqlite3_open_v2(sqliteURL.path, &database, flags, nil)
    defer { sqlite3_close_v2(database) }
    guard openStatus == SQLITE_OK, let database else {
      throw Self.classifySQLiteError(code: openStatus, database: database)
    }

    try execute(database, "PRAGMA busy_timeout = 5000")
    try execute(database, "PRAGMA secure_delete = ON")
    let version = try readUserVersion(database)
    guard version == 0 || version == 1 else {
      throw StorageError.unsupportedRevision
    }
  }

  private func performCommit(_ request: LibraryCommitRequest) throws(CommitFailure) -> DiskFingerprint? {
    let openFlags: Int32
    var claimedFreshCreation = false

    switch request.kind {
    case .migrate:
      try mapStorage { () throws(StorageError) in try ensureProtectedDirectory() }

      if let previous = observedDiskFingerprint {
        let current = try mapStorage { () throws(StorageError) in try captureDiskFingerprint() }
        if previous.legacy != current.legacy {
          throw .externalDrift
        }
        if previous.sqlite.inode == nil {
          try claimFreshDatabaseFile()
          claimedFreshCreation = true
        }
      }

      try mapStorage { () throws(StorageError) in
        switch try inspectItem(at: sqliteURL) {
        case .missing, .regular:
          break
        case .directory, .other:
          throw StorageError.corrupt
        }
        try ensureSidecarsAreRegularOrMissing()
      }
      openFlags =
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW
        | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION

    case .upsert:
      switch try mapStorage({ () throws(StorageError) in try inspectItem(at: directory) }) {
      case .missing:
        throw .requestRejected(.corrupt)
      case .directory:
        break
      case .regular, .other:
        throw .diskDamaged(.corrupt)
      }
      switch try mapStorage({ () throws(StorageError) in try inspectItem(at: sqliteURL) }) {
      case .missing:
        throw .requestRejected(.corrupt)
      case .regular:
        break
      case .directory, .other:
        throw .diskDamaged(.corrupt)
      }
      try mapStorage { () throws(StorageError) in
        try ensureSidecarsAreRegularOrMissing()
        try applyFileProtection(at: directory)
      }
      openFlags =
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW
        | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
    }

    var handle: OpaquePointer?
    let openStatus = sqlite3_open_v2(sqliteURL.path, &handle, openFlags, nil)
    defer { sqlite3_close_v2(handle) }
    guard openStatus == SQLITE_OK, let database = handle else {
      throw Self.mapCommitError(Self.classifySQLiteError(code: openStatus, database: handle))
    }

    try mapStorage { () throws(StorageError) in
      try applyFileProtection(at: sqliteURL)
      try execute(database, "PRAGMA secure_delete = ON")
      try execute(database, "PRAGMA busy_timeout = 5000")
      if let maxPageCount, maxPageCount > 0 {
        try execute(database, "PRAGMA max_page_count = \(maxPageCount)")
      }
    }

    var preCommitFingerprint = DiskFingerprint()
    var didModifyDatabase = request.kind == .migrate
    let walCommittedFrames = try commitTransaction(database) { () throws(CommitFailure) in
      let current = try mapStorage { () throws(StorageError) in try captureDiskFingerprint() }
      if let previous = observedDiskFingerprint {
        switch request.kind {
        case .migrate:
          if previous.legacy != current.legacy {
            throw .externalDrift
          }
          if !claimedFreshCreation
            && (previous.sqlite != current.sqlite || previous.wal != current.wal)
          {
            throw .externalDrift
          }
        case .upsert:
          if previous.sqlite != current.sqlite || previous.wal != current.wal {
            throw .externalDrift
          }
        }
      }
      preCommitFingerprint = current

      let version = try mapStorage { () throws(StorageError) in try readUserVersion(database) }
      guard version == 0 || version == 1 else {
        throw .diskDamaged(.unsupportedRevision)
      }

      switch request.kind {
      case .migrate:
        if version == 1 {
          throw claimedFreshCreation ? .externalDrift : .requestRejected(.corrupt)
        }
        guard !(try mapStorage({ () throws(StorageError) in try hasAnySchemaObject(database) }))
        else {
          throw claimedFreshCreation ? .externalDrift : .diskDamaged(.corrupt)
        }
        try mapStorage { () throws(StorageError) in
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
        }

      case .upsert:
        if version == 0 {
          throw .requestRejected(.corrupt)
        }
        try mapStorage { () throws(StorageError) in try validateStoriesSchema(database) }
        for row in request.rows {
          var existingRows: [StoredLibraryRow] = []
          try mapStorage { () throws(StorageError) in
            try query(
              database,
              "SELECT id, rank, body FROM stories WHERE lower(id) = ?",
              [.text(row.id.lowercased())]
            ) { stmt throws(StorageError) in
              guard
                let existingID = Self.columnString(stmt, index: 0),
                sqlite3_column_type(stmt, 1) == SQLITE_INTEGER,
                sqlite3_column_type(stmt, 2) == SQLITE_BLOB,
                let rawBlob = sqlite3_column_blob(stmt, 2)
              else { throw StorageError.corrupt }
              let byteCount = Int(sqlite3_column_bytes(stmt, 2))
              guard byteCount > 0, byteCount <= maxRowBytes else {
                throw StorageError.corrupt
              }
              existingRows.append(
                StoredLibraryRow(
                  id: existingID,
                  rank: sqlite3_column_int64(stmt, 1),
                  body: Data(bytes: rawBlob, count: byteCount)
                )
              )
            }
          }
          if existingRows.count > 1 {
            throw .diskDamaged(.corrupt)
          }
          if let existing = existingRows.first {
            guard existing.id == row.id else {
              throw .requestRejected(.corrupt)
            }
            if existing == row {
              continue
            }
          } else {
            guard Self.isCanonicalStoryID(row.id) else {
              throw .requestRejected(.corrupt)
            }
          }
          didModifyDatabase = true
          try mapStorage { () throws(StorageError) in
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
        var exceedsCapacity = false
        try mapStorage { () throws(StorageError) in
          try query(database, "SELECT COUNT(*), COALESCE(SUM(length(body)), 0) FROM stories") { stmt in
            exceedsCapacity =
              sqlite3_column_int64(stmt, 0) > Int64(maxRowCount)
              || sqlite3_column_int64(stmt, 1) > Int64(maxSnapshotBytes)
          }
        }
        if exceedsCapacity {
          throw .requestRejected(.corrupt)
        }
      }
    }

    var expectedOpenWAL: DiskFingerprint?
    if let walFrames = walCommittedFrames {
      guard let beforeClose = try? captureDiskFingerprint(),
        beforeClose.sqlite == preCommitFingerprint.sqlite,
        beforeClose.wal.validFrameCount == Int(walFrames),
        let afterHeader = beforeClose.wal.header,
        afterHeader.count == 32
      else {
        return nil
      }
      if let beforeHeader = preCommitFingerprint.wal.header, beforeHeader.count == 32 {
        let validCycle =
          afterHeader == beforeHeader
          ? Int(walFrames) > preCommitFingerprint.wal.validFrameCount
          : Self.bigEndianUInt32(afterHeader, at: 16)
            == Self.bigEndianUInt32(beforeHeader, at: 16) &+ 1
        guard validCycle else { return nil }
      }

      var expectedOpen = beforeClose
      if Int(walFrames) >= walAutoCheckpointFrames {
        var logFrames: Int32 = 0
        var ckptFrames: Int32 = 0
        let status = sqlite3_wal_checkpoint_v2(
          database,
          "main",
          SQLITE_CHECKPOINT_PASSIVE,
          &logFrames,
          &ckptFrames
        )
        guard status == SQLITE_OK, logFrames == walFrames else {
          return nil
        }
        if ckptFrames > 0 {
          guard let afterCheckpoint = try? captureDiskFingerprint(),
            afterCheckpoint.sqlite.inode == preCommitFingerprint.sqlite.inode,
            afterCheckpoint.sqlite.changeCounter == preCommitFingerprint.sqlite.changeCounter
              || afterCheckpoint.sqlite.changeCounter
                == preCommitFingerprint.sqlite.changeCounter.map({ $0 &+ 1 }),
            afterCheckpoint.wal.validFrameCount == Int(walFrames),
            afterCheckpoint.wal.header == afterHeader
          else {
            return nil
          }
          expectedOpen = afterCheckpoint
        }
      }
      expectedOpenWAL = expectedOpen
    }

    sqlite3_close_v2(handle)
    handle = nil

    guard let postCommit = try? captureDiskFingerprint() else {
      return nil
    }
    if let expectedOpenWAL {
      if postCommit == expectedOpenWAL {
        return postCommit
      }
      let cleanLastClose =
        postCommit.sqlite.inode == preCommitFingerprint.sqlite.inode
        && (postCommit.sqlite.changeCounter == preCommitFingerprint.sqlite.changeCounter
          || postCommit.sqlite.changeCounter
            == preCommitFingerprint.sqlite.changeCounter.map({ $0 &+ 1 }))
        && postCommit.wal.validFrameCount == 0
        && (postCommit.wal.inode == nil || postCommit.wal.size == 0)
      return cleanLastClose ? postCommit : nil
    }
    if didModifyDatabase {
      let expectedCC = preCommitFingerprint.sqlite.changeCounter.map { $0 &+ 1 } ?? 1
      let exactRollback =
        postCommit.wal.inode == nil
        && postCommit.sqlite.inode == preCommitFingerprint.sqlite.inode
        && postCommit.sqlite.changeCounter == expectedCC
      return exactRollback ? postCommit : nil
    }
    let unchanged =
      postCommit.sqlite == preCommitFingerprint.sqlite
      && postCommit.wal == preCommitFingerprint.wal
    return unchanged ? postCommit : nil
  }

  private static func bigEndianUInt32(_ data: Data, at offset: Int) -> UInt32 {
    let index = data.startIndex + offset
    return (UInt32(data[index]) << 24)
      | (UInt32(data[index + 1]) << 16)
      | (UInt32(data[index + 2]) << 8)
      | UInt32(data[index + 3])
  }

  private func claimFreshDatabaseFile() throws(CommitFailure) {
    let fd = Darwin.open(sqliteURL.path, O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW, 0o600)
    if fd >= 0 {
      _ = Darwin.close(fd)
      return
    }
    switch errno {
    case EEXIST:
      throw .externalDrift
    case ENOSPC, EDQUOT:
      throw .transient(.diskFull)
    case ELOOP, EISDIR:
      throw .diskDamaged(.corrupt)
    default:
      throw .transient(.unavailable)
    }
  }

  private func ensureProtectedDirectory() throws(StorageError) {
    switch try inspectItem(at: directory) {
    case .missing:
      do {
        try FileManager.default.createDirectory(
          at: directory,
          withIntermediateDirectories: true,
          attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
      } catch {
        throw Self.isOutOfSpaceError(error) ? .diskFull : .unavailable
      }
    case .directory:
      break
    case .regular, .other:
      throw StorageError.corrupt
    }
    try applyFileProtection(at: directory)
  }

  private func applyFileProtection(at url: URL) throws(StorageError) {
    do {
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: url.path
      )
    } catch {
      throw Self.isOutOfSpaceError(error) ? .diskFull : .unavailable
    }
  }

  private func validateCommitRequest(_ request: LibraryCommitRequest) throws(StorageError) {
    guard (0...Self.maxSafeInteger).contains(request.expectedRevision),
      request.rows.count <= maxRowCount
    else {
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

  private func captureDiskFingerprint() throws(StorageError) -> DiskFingerprint {
    var sqlite = SQLiteFileStamp()
    if let attrs = try regularAttributesIfPresent(at: sqliteURL) {
      let size = (attrs[.size] as? NSNumber)?.int64Value
      var changeCounter: UInt32?
      if let size, size >= 28 {
        let header = try readPrefix(at: sqliteURL, count: 28)
        if header.count == 28 {
          changeCounter = Self.bigEndianUInt32(header, at: 24)
        }
      }
      sqlite = SQLiteFileStamp(
        inode: (attrs[.systemFileNumber] as? NSNumber)?.uint64Value,
        size: size,
        changeCounter: changeCounter,
        modifiedAt: attrs[.modificationDate] as? Date
      )
    }

    var legacy = LegacyFileStamp()
    if let attrs = try regularAttributesIfPresent(at: legacyJSONURL) {
      legacy = LegacyFileStamp(
        inode: (attrs[.systemFileNumber] as? NSNumber)?.uint64Value,
        size: (attrs[.size] as? NSNumber)?.int64Value,
        modifiedAt: attrs[.modificationDate] as? Date
      )
    }

    return DiskFingerprint(sqlite: sqlite, wal: try captureWALStamp(), legacy: legacy)
  }

  private func captureWALStamp() throws(StorageError) -> WALFileStamp {
    guard let attrs = try regularAttributesIfPresent(at: walURL) else {
      return WALFileStamp()
    }
    let inode = (attrs[.systemFileNumber] as? NSNumber)?.uint64Value
    let size = (attrs[.size] as? NSNumber)?.int64Value
    let modifiedAt = attrs[.modificationDate] as? Date
    guard let size, size >= 32 else {
      return WALFileStamp(inode: inode, size: size, modifiedAt: modifiedAt)
    }

    let handle: FileHandle
    do {
      handle = try FileHandle(forReadingFrom: walURL)
    } catch {
      if Self.isMissingFileError(error) { return WALFileStamp() }
      throw StorageError.unavailable
    }
    defer { try? handle.close() }

    let header: Data
    do {
      header = try handle.read(upToCount: 32) ?? Data()
    } catch {
      throw StorageError.unavailable
    }
    guard header.count == 32 else {
      return WALFileStamp(inode: inode, size: size, header: header, modifiedAt: modifiedAt)
    }

    let pageSize = Int(Self.bigEndianUInt32(header, at: 8))
    let headerSalts = header[16..<24]
    var validFrameCount = 0
    var lastValidFrameTail: Data?

    if pageSize >= 512, pageSize <= 65_536 {
      let frameStride = Int64(24 + pageSize)
      let totalFrames = Int((size - 32) / frameStride)
      func readFrameHeader(_ index: Int) throws(StorageError) -> Data {
        do {
          try handle.seek(toOffset: UInt64(32 + Int64(index) * frameStride))
          return try handle.read(upToCount: 24) ?? Data()
        } catch {
          throw StorageError.unavailable
        }
      }
      var low = 0
      var high = totalFrames
      while low < high {
        let mid = low + (high - low) / 2
        let frameHeader = try readFrameHeader(mid)
        if frameHeader.count == 24 && frameHeader[8..<16] == headerSalts {
          low = mid + 1
        } else {
          high = mid
        }
      }
      validFrameCount = low
      if validFrameCount > 0 {
        let lastHeader = try readFrameHeader(validFrameCount - 1)
        if lastHeader.count == 24 {
          lastValidFrameTail = Data(lastHeader[8..<24])
        }
      }
    }

    return WALFileStamp(
      inode: inode,
      size: size,
      header: header,
      validFrameCount: validFrameCount,
      lastValidFrameTail: lastValidFrameTail,
      modifiedAt: modifiedAt
    )
  }

  private func regularAttributesIfPresent(at url: URL) throws(StorageError) -> [FileAttributeKey: Any]? {
    let attrs: [FileAttributeKey: Any]
    do {
      attrs = try FileManager.default.attributesOfItem(atPath: url.path)
    } catch {
      if Self.isMissingFileError(error) {
        return nil
      }
      throw StorageError.unavailable
    }
    guard (attrs[.type] as? FileAttributeType) == .typeRegular else {
      throw StorageError.corrupt
    }
    return attrs
  }

  private func readPrefix(at url: URL, count: Int) throws(StorageError) -> Data {
    let handle: FileHandle
    do {
      handle = try FileHandle(forReadingFrom: url)
    } catch {
      if Self.isMissingFileError(error) { return Data() }
      throw StorageError.unavailable
    }
    defer { try? handle.close() }
    do {
      return try handle.read(upToCount: count) ?? Data()
    } catch {
      throw StorageError.unavailable
    }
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

  private func hasAnySchemaObject(_ database: OpaquePointer) throws(StorageError) -> Bool {
    var exists = false
    try query(database, "SELECT 1 FROM sqlite_master LIMIT 1") { _ in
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
      guard rows.count < maxRowCount,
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

  private func mapStorage<T>(_ work: () throws(StorageError) -> T) throws(CommitFailure) -> T {
    do throws(StorageError) {
      return try work()
    } catch {
      throw Self.mapCommitError(error)
    }
  }

  private func commitTransaction(
    _ database: OpaquePointer,
    _ work: () throws(CommitFailure) -> Void
  ) throws(CommitFailure) -> Int32? {
    try mapStorage { () throws(StorageError) in try execute(database, "BEGIN IMMEDIATE") }
    var walCommittedFrames: Int32?
    do throws(CommitFailure) {
      try work()
      var commitError: CommitFailure?
      withUnsafeMutablePointer(to: &walCommittedFrames) { ptr in
        _ = sqlite3_wal_hook(
          database,
          { context, _, _, pages in
            context?.assumingMemoryBound(to: Int32?.self).pointee = pages
            return SQLITE_OK
          },
          ptr
        )
        defer { _ = sqlite3_wal_hook(database, nil, nil) }
        do throws(CommitFailure) {
          try mapStorage { () throws(StorageError) in try execute(database, "COMMIT") }
        } catch {
          commitError = error
        }
      }
      if let commitError {
        throw commitError
      }
    } catch {
      _ = try? execute(database, "ROLLBACK")
      throw error
    }
    return walCommittedFrames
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

  private static func mapCommitError(_ error: StorageError) -> CommitFailure {
    switch error {
    case .corrupt, .unsupportedRevision:
      return .diskDamaged(error)
    case .staleCommit:
      return .externalDrift
    case .diskFull, .unavailable:
      return .transient(error)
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

  private static func isOutOfSpaceError(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain, nsError.code == NSFileWriteOutOfSpaceError {
      return true
    }
    if nsError.domain == NSPOSIXErrorDomain,
      nsError.code == Int(ENOSPC) || nsError.code == Int(EDQUOT)
    {
      return true
    }
    if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError {
      return isOutOfSpaceError(underlying)
    }
    return false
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
