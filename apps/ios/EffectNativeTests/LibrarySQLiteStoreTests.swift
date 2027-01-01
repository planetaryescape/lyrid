import Foundation
import LyridEffect
import React
import SQLite3
import XCTest

final class LibrarySQLiteStoreTests: XCTestCase {
  private static let guestOneID = "0A1B2C3D-4E5F-4678-9ABC-DEF012345678"
  private static let guestTwoID = "9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D"
  private static let accountID = "B1234567-89AB-4CDE-8F01-23456789ABCD"
  private static let twinID = "C2345678-9ABC-4DEF-8012-3456789ABCDE"

  private var directory: URL!

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-library-store-tests-\(UUID().uuidString)", isDirectory: true)
  }

  override func tearDownWithError() throws {
    if let directory {
      try? FileManager.default.removeItem(at: directory)
    }
  }

  func testReactNativeModuleRegistrationAndSelectors() {
    XCTAssertFalse(LyridLibraryStore.requiresMainQueueSetup())
    XCTAssertEqual(LyridLibraryStore.moduleName(), "LyridLibraryStore")
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains(where: { $0 === LyridLibraryStore.self }),
      "LyridLibraryStore must be registered with RCTGetModuleClasses()"
    )
    XCTAssertTrue(LyridLibraryStore.instancesRespond(to: NSSelectorFromString("readLibrary:reject:")))
    XCTAssertTrue(
      LyridLibraryStore.instancesRespond(to: NSSelectorFromString("commitLibrary:resolve:reject:"))
    )
  }

  func testReadEmptyStoreDoesNotMutateDiskAndBlocksBlindCommit() async throws {
    let store = LibrarySQLiteStore(directory: directory)

    await expectError(.staleCommit) {
      _ = try await store.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [])
      )
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))

    let initial = try await store.read()
    XCTAssertEqual(initial, .sqlite(userVersion: 0, revision: 0, rows: []))
    XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))

    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [row(id: Self.guestOneID, rank: 1, title: "Unmigrated")]
        )
      )
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))

    // Rejected upsert on empty v0 must not poison the healthy store: migrate succeeds directly.
    let migratedRevision = try await store.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [])
    )
    XCTAssertEqual(migratedRevision, 1)

    let reopened = LibrarySQLiteStore(directory: directory)
    let afterMigration = try await reopened.read()
    XCTAssertEqual(afterMigration, .sqlite(userVersion: 1, revision: 0, rows: []))
  }

  func testLegacyJsonMigrationPreservesExactBytesRanksAndLeavesLegacyFileUntouched() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let legacyURL = directory.appendingPathComponent("Library.json", isDirectory: false)
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    let legacyBytes = Data(
      #"[{"id":"9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D","title":"clear 👋 water 𝄞","paragraphs":["café 日本"]}]"#
        .utf8
    )
    try legacyBytes.write(to: legacyURL, options: .atomic)

    let store = LibrarySQLiteStore(directory: directory)
    let readBeforeMigration = try await store.read()
    XCTAssertEqual(
      readBeforeMigration,
      .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes)
    )
    XCTAssertFalse(FileManager.default.fileExists(atPath: sqliteURL.path))

    let rowLow = row(id: Self.guestOneID, rank: 10, title: "Minimal Guest")
    let rowHigh = StoredLibraryRow(
      id: Self.guestTwoID,
      rank: 40,
      body: Data(#"{"id":"9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D","title":"clear 👋 water 𝄞"}"#.utf8)
    )
    let rowAccount = row(id: Self.accountID, rank: 35, title: "Hidden Account Copy")

    let rev = try await store.commit(
      LibraryCommitRequest(
        kind: .migrate,
        expectedRevision: 0,
        rows: [rowLow, rowAccount, rowHigh]
      )
    )
    XCTAssertEqual(rev, 1)
    XCTAssertEqual(try Data(contentsOf: legacyURL), legacyBytes)

    #if !targetEnvironment(simulator)
    let dirAttrs = try FileManager.default.attributesOfItem(atPath: directory.path)
    XCTAssertEqual(
      dirAttrs[.protectionKey] as? FileProtectionType,
      .completeUntilFirstUserAuthentication
    )
    let dbAttrs = try FileManager.default.attributesOfItem(atPath: sqliteURL.path)
    XCTAssertEqual(
      dbAttrs[.protectionKey] as? FileProtectionType,
      .completeUntilFirstUserAuthentication
    )
    #endif

    let backupValues = try sqliteURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertNotEqual(backupValues.isExcludedFromBackup, true)

    let reopened = LibrarySQLiteStore(directory: directory)
    let restored = try await reopened.read()
    XCTAssertEqual(
      restored,
      .sqlite(userVersion: 1, revision: 0, rows: [rowHigh, rowAccount, rowLow])
    )

    // Second migration on v1 is a request rejection and must not wedge subsequent valid upserts.
    await expectError(.corrupt) {
      _ = try await reopened.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [rowLow])
      )
    }
    let afterRejectedMigrate = try await reopened.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [rowLow])
    )
    XCTAssertEqual(afterRejectedMigrate, 1)
  }

  func testAtomicRowDiffUpsertPreservesUntouchedRowsAndFencesStaleCommits() async throws {
    let store = LibrarySQLiteStore(directory: directory)
    _ = try await store.read()

    let guestRow = row(id: Self.guestTwoID, rank: 40, title: "Guest Original")
    let accountRow = row(id: Self.accountID, rank: 35, title: "Hidden Account")
    let twinRow = row(id: Self.twinID, rank: 25, title: "Hidden Twin")
    let rev1 = try await store.commit(
      LibraryCommitRequest(
        kind: .migrate,
        expectedRevision: 0,
        rows: [guestRow, accountRow, twinRow]
      )
    )
    XCTAssertEqual(rev1, 1)

    try executeSQL(
      """
      CREATE TRIGGER guard_account_update BEFORE UPDATE ON stories
      WHEN old.id = '\(Self.accountID)'
      BEGIN SELECT RAISE(ABORT, 'rewrote untouched account row'); END;
      CREATE TRIGGER guard_twin_update BEFORE UPDATE ON stories
      WHEN old.id = '\(Self.twinID)'
      BEGIN SELECT RAISE(ABORT, 'rewrote untouched twin row'); END;
      CREATE TRIGGER guard_no_delete BEFORE DELETE ON stories
      BEGIN SELECT RAISE(ABORT, 'deleted row during upsert'); END;
      """
    )

    // Installing SQLite triggers modifies the DB header; reload observes the new revision.
    guard case .sqlite(1, let revAfterTriggers, _) = try await store.read() else {
      XCTFail("Expected v1 snapshot after installing triggers")
      return
    }
    XCTAssertGreaterThan(revAfterTriggers, rev1)

    let updatedGuest = row(id: Self.guestTwoID, rank: 40, title: "Guest Note Saved")
    let rev2 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: revAfterTriggers, rows: [updatedGuest])
    )
    XCTAssertEqual(rev2, revAfterTriggers + 1)

    // No-op upsert with identical bytes advances revision without rewriting untouched rows or breaking post-commit fencing.
    let rev3 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: rev2, rows: [accountRow])
    )
    XCTAssertEqual(rev3, rev2 + 1)
    let updatedGuest2 = row(id: Self.guestTwoID, rank: 40, title: "Guest Note Saved Again")
    let rev4 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: rev3, rows: [updatedGuest2])
    )
    XCTAssertEqual(rev4, rev3 + 1)

    // Stale expectedRevision (behind and ahead) must fail closed without touching disk.
    for staleExpected: Int64 in [0, rev1, revAfterTriggers, rev2, rev3, rev4 + 1] {
      await expectError(.staleCommit) {
        _ = try await store.commit(
          LibraryCommitRequest(
            kind: .upsert,
            expectedRevision: staleExpected,
            rows: [row(id: Self.guestTwoID, rank: 40, title: "Stale Overwrite")]
          )
        )
      }
    }

    let reopened = LibrarySQLiteStore(directory: directory)
    let afterUpsert = try await reopened.read()
    XCTAssertEqual(
      afterUpsert,
      .sqlite(userVersion: 1, revision: 0, rows: [updatedGuest2, accountRow, twinRow])
    )
  }

  func testExactLowercaseKeyUpdatePreservesSpellingAndRejectsLogicalCollisions() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let lowerID = Self.guestTwoID.lowercased()
    let initialBody = Data(#"{"id":"\#(lowerID)","title":"Lower Initial"}"#.utf8)
    let accountRow = row(id: Self.accountID, rank: 35, title: "Hidden Account")
    try executeSQL(
      """
      CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
      INSERT INTO stories (id, rank, body) VALUES ('\(lowerID)', 7, X'\(hex(initialBody))');
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.accountID)', 35, X'\(hex(accountRow.body))');
      PRAGMA user_version = 1;
      CREATE TRIGGER guard_account BEFORE UPDATE ON stories
      WHEN old.id = '\(Self.accountID)'
      BEGIN SELECT RAISE(ABORT, 'rewrote untouched account row'); END;
      """
    )

    let store = LibrarySQLiteStore(directory: directory)
    let loaded = try await store.read()
    XCTAssertEqual(
      loaded,
      .sqlite(
        userVersion: 1,
        revision: 0,
        rows: [accountRow, StoredLibraryRow(id: lowerID, rank: 7, body: initialBody)]
      )
    )

    // Exact lowercase update preserves spelling and rank without touching other rows.
    let updatedLower = StoredLibraryRow(
      id: lowerID,
      rank: 7,
      body: Data(#"{"id":"\#(lowerID)","title":"Lower Updated"}"#.utf8)
    )
    let rev1 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [updatedLower])
    )
    XCTAssertEqual(rev1, 1)

    // Case-changing collisions and non-canonical new rows fail corrupt without poisoning the store.
    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: rev1,
          rows: [row(id: Self.guestTwoID, rank: 7, title: "Uppercase Collision")]
        )
      )
    }
    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: rev1,
          rows: [row(id: Self.accountID.lowercased(), rank: 35, title: "Lowercase Collision")]
        )
      )
    }
    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: rev1,
          rows: [row(id: Self.guestOneID.lowercased(), rank: 5, title: "New Lowercase")]
        )
      )
    }

    // Valid exact-spelling commit still succeeds immediately at rev1 without needing reload.
    let updatedLower2 = StoredLibraryRow(
      id: lowerID,
      rank: 7,
      body: Data(#"{"id":"\#(lowerID)","title":"Lower Still Writable"}"#.utf8)
    )
    let rev2 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: rev1, rows: [updatedLower2])
    )
    XCTAssertEqual(rev2, 2)

    // Exact lowercase update also succeeds through LyridLibraryStore bridge.
    let bridge = LyridLibraryStore(store: LibrarySQLiteStore(directory: directory))
    let bridgeRead = callBridge { resolve, reject in
      bridge.readLibrary(resolve, reject: reject)
    }
    XCTAssertEqual(bridgeRead["kind"] as? String, "sqlite")
    let bridgeUpdatedBody = Data(#"{"id":"\#(lowerID)","title":"Bridge Lower Updated"}"#.utf8)
    let bridgeCommit = callBridge { resolve, reject in
      bridge.commitLibrary(
        [
          "version": 1,
          "kind": "upsert",
          "expectedRevision": 0,
          "rows": [[
            "id": lowerID,
            "rank": 7,
            "bodyBase64": bridgeUpdatedBody.base64EncodedString(),
          ]],
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(bridgeCommit["kind"] as? String, "committed")
    XCTAssertEqual((bridgeCommit["revision"] as? NSNumber)?.int64Value, 1)

    let reopened = try await LibrarySQLiteStore(directory: directory).read()
    XCTAssertEqual(
      reopened,
      .sqlite(
        userVersion: 1,
        revision: 0,
        rows: [accountRow, StoredLibraryRow(id: lowerID, rank: 7, body: bridgeUpdatedBody)]
      )
    )
  }

  func testDetectsExternalEditsAndSerializesConcurrentAndCancelledCommits() async throws {
    let store = LibrarySQLiteStore(directory: directory)
    _ = try await store.read()
    let initial = row(id: Self.guestOneID, rank: 10, title: "Initial")
    let rev1 = try await store.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [initial])
    )
    XCTAssertEqual(rev1, 1)

    // Repeated read with no external change keeps revision stable.
    let stableRead = try await store.read()
    XCTAssertEqual(stableRead, .sqlite(userVersion: 1, revision: rev1, rows: [initial]))

    // External SQLite edit invalidates stale expectedRevision and advances revision on reload.
    let externalBody = Data(#"{"id":"\#(Self.guestOneID)","title":"External Writer"}"#.utf8)
    try executeSQL(
      "UPDATE stories SET body = X'\(hex(externalBody))' WHERE id = '\(Self.guestOneID)';"
    )
    await expectError(.staleCommit) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: rev1,
          rows: [row(id: Self.guestOneID, rank: 10, title: "Stale Local Writer")]
        )
      )
    }

    guard case .sqlite(1, let revAfterExternal, let rowsAfterExternal) = try await store.read() else {
      XCTFail("Expected v1 snapshot after external edit")
      return
    }
    XCTAssertGreaterThan(revAfterExternal, rev1)
    XCTAssertEqual(
      rowsAfterExternal,
      [StoredLibraryRow(id: Self.guestOneID, rank: 10, body: externalBody)]
    )

    // Concurrent racing commits at the same expectedRevision serialize: exactly one wins.
    let (successes, staleCount) = await withTaskGroup(
      of: Result<Int64, LibrarySQLiteStore.StorageError>.self
    ) { group in
      for index in 0..<4 {
        let candidate = row(id: Self.guestOneID, rank: 10, title: "Racer \(index)")
        group.addTask {
          do {
            return .success(
              try await store.commit(
                LibraryCommitRequest(
                  kind: .upsert,
                  expectedRevision: revAfterExternal,
                  rows: [candidate]
                )
              )
            )
          } catch let error as LibrarySQLiteStore.StorageError {
            return .failure(error)
          } catch {
            return .failure(.unavailable)
          }
        }
      }
      var wins: [Int64] = []
      var stale = 0
      for await result in group {
        if case .success(let rev) = result { wins.append(rev) }
        else if case .failure(.staleCommit) = result { stale += 1 }
      }
      return (wins, stale)
    }
    XCTAssertEqual(successes, [revAfterExternal + 1])
    XCTAssertEqual(staleCount, 3)

    // Pre-cancelled commit task must fail unavailable without mutating disk or revision.
    let revBeforeCancel = revAfterExternal + 1
    let cancelCandidate = row(id: Self.guestOneID, rank: 10, title: "Should Not Write")
    let cancelledTask = Task { () -> LibrarySQLiteStore.StorageError? in
      withUnsafeCurrentTask { $0?.cancel() }
      do {
        _ = try await store.commit(
          LibraryCommitRequest(
            kind: .upsert,
            expectedRevision: revBeforeCancel,
            rows: [cancelCandidate]
          )
        )
        return nil
      } catch let error as LibrarySQLiteStore.StorageError {
        return error
      } catch {
        return .corrupt
      }
    }
    let cancelError = await cancelledTask.value
    XCTAssertEqual(cancelError, .unavailable)

    guard case .sqlite(1, let revAfterCancel, let rowsAfterCancel) = try await store.read() else {
      XCTFail("Expected coherent snapshot after pre-cancelled commit task")
      return
    }
    XCTAssertEqual(revAfterCancel, revBeforeCancel)
    XCTAssertNotEqual(rowsAfterCancel, [cancelCandidate])

    let followUp = row(id: Self.guestOneID, rank: 10, title: "After Cancel Follow-Up")
    let finalRev = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: revAfterCancel, rows: [followUp])
    )
    XCTAssertEqual(finalRev, revAfterCancel + 1)
  }

  func testHotRollbackJournalRecoveryRestoresCommittedDataAndLeavesUnsupportedUntouched() async throws {
    let stagingDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-hot-journal-stage-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: stagingDir) }
    try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

    let stageDB = stagingDir.appendingPathComponent("Library.sqlite", isDirectory: false)
    let stageJournal = stagingDir.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    let committedBody = Data((#"{"id":"\#(Self.guestOneID)","state":"committed"}"# + String(repeating: " ", count: 8_000)).utf8)
    let uncommittedBody = Data((#"{"id":"\#(Self.guestOneID)","state":"crashed"}"# + String(repeating: " ", count: 500_000)).utf8)

    var db: OpaquePointer?
    defer { sqlite3_close_v2(db) }
    XCTAssertEqual(sqlite3_open(stageDB.path, &db), SQLITE_OK)
    XCTAssertEqual(
      sqlite3_exec(
        db,
        """
        PRAGMA page_size = 1024;
        PRAGMA journal_mode = DELETE;
        PRAGMA cache_size = 1;
        PRAGMA cache_spill = 1;
        CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
        INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 10, X'\(hex(committedBody))');
        PRAGMA user_version = 1;
        BEGIN IMMEDIATE;
        UPDATE stories SET body = X'\(hex(uncommittedBody))' WHERE id = '\(Self.guestOneID)';
        """,
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )
    let stageJournalData = try Data(contentsOf: stageJournal)
    XCTAssertGreaterThan(stageJournalData.count, 512)
    XCTAssertEqual(hex(stageJournalData.prefix(8)), "d9d505f920a163d7")

    // Copy mid-transaction DB + hot journal to simulate sudden process death.
    let crashDB = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    let crashJournal = directory.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    try FileManager.default.copyItem(at: stageDB, to: crashDB)
    try FileManager.default.copyItem(at: stageJournal, to: crashJournal)
    _ = sqlite3_exec(db, "ROLLBACK;", nil, nil, nil)

    let store = LibrarySQLiteStore(directory: directory)
    let recovered = try await store.read()
    XCTAssertEqual(
      recovered,
      .sqlite(
        userVersion: 1,
        revision: 0,
        rows: [StoredLibraryRow(id: Self.guestOneID, rank: 10, body: committedBody)]
      )
    )
    XCTAssertFalse(FileManager.default.fileExists(atPath: crashJournal.path))

    let afterRecoveryRow = row(id: Self.guestOneID, rank: 10, title: "Saved After Recovery")
    let rev1 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [afterRecoveryRow])
    )
    XCTAssertEqual(rev1, 1)

    // A user_version = 2 DB paired with a hot journal must stay completely untouched.
    try FileManager.default.removeItem(at: crashDB)
    try executeSQL("PRAGMA user_version = 2;")
    let v2Original = try Data(contentsOf: crashDB)
    let fakeJournal = Data(repeating: 0xAA, count: 512)
    try fakeJournal.write(to: crashJournal, options: .atomic)
    await expectError(.unsupportedRevision) {
      _ = try await LibrarySQLiteStore(directory: directory).read()
    }
    XCTAssertEqual(try Data(contentsOf: crashDB), v2Original)
    XCTAssertEqual(try Data(contentsOf: crashJournal), fakeJournal)
  }

  func testInterruptedInitialMigrationHotJournalRecoversAndMigratesCleanly() async throws {
    let legacyBytes = Data(#"[{"id":"0A1B2C3D-4E5F-4678-9ABC-DEF012345678","title":"Legacy"}]"#.utf8)
    let migratedRow = row(id: Self.guestOneID, rank: 10, title: "Migrated Cleanly")

    // 1. 0-byte Library.sqlite paired with a hot rollback journal header (crashed before page 1 flush).
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    let journalURL = directory.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    let legacyURL = directory.appendingPathComponent("Library.json", isDirectory: false)
    try legacyBytes.write(to: legacyURL, options: .atomic)
    try Data().write(to: sqliteURL, options: .atomic)
    var zeroByteHotJournal = Data(repeating: 0, count: 512)
    zeroByteHotJournal.replaceSubrange(
      0..<8,
      with: [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]
    )
    zeroByteHotJournal.replaceSubrange(20..<24, with: [0x00, 0x00, 0x02, 0x00])
    zeroByteHotJournal.replaceSubrange(24..<28, with: [0x00, 0x00, 0x10, 0x00])
    try zeroByteHotJournal.write(to: journalURL, options: .atomic)

    let zeroByteStore = LibrarySQLiteStore(directory: directory)
    let zeroByteRead = try await zeroByteStore.read()
    XCTAssertEqual(zeroByteRead, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))
    let zeroByteRev = try await zeroByteStore.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [migratedRow])
    )
    XCTAssertEqual(zeroByteRev, 1)
    XCTAssertFalse(FileManager.default.fileExists(atPath: journalURL.path))
    let zeroByteReopened = try await LibrarySQLiteStore(directory: directory).read()
    XCTAssertEqual(zeroByteReopened, .sqlite(userVersion: 1, revision: 0, rows: [migratedRow]))

    // 2. Spilled mid-migration crash (non-empty user_version = 0 DB + real SQLite hot journal).
    let stageDir = directory.appendingPathComponent("mid-migrate-stage", isDirectory: true)
    let crashDir = directory.appendingPathComponent("mid-migrate-crash", isDirectory: true)
    try FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: crashDir, withIntermediateDirectories: true)
    try legacyBytes.write(
      to: crashDir.appendingPathComponent("Library.json", isDirectory: false),
      options: .atomic
    )

    let stageDB = stageDir.appendingPathComponent("Library.sqlite", isDirectory: false)
    let stageJournal = stageDir.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    let spilledBody = Data(repeating: 0x78, count: 500_000)
    var db: OpaquePointer?
    defer { sqlite3_close_v2(db) }
    XCTAssertEqual(sqlite3_open(stageDB.path, &db), SQLITE_OK)
    XCTAssertEqual(
      sqlite3_exec(
        db,
        """
        PRAGMA page_size = 1024;
        PRAGMA journal_mode = DELETE;
        PRAGMA cache_size = 1;
        PRAGMA cache_spill = 1;
        BEGIN IMMEDIATE;
        CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
        INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 10, X'\(hex(spilledBody))');
        """,
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )
    let crashDB = crashDir.appendingPathComponent("Library.sqlite", isDirectory: false)
    let crashJournal = crashDir.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    let spilledStageJournal = try Data(contentsOf: stageJournal)
    XCTAssertGreaterThan(spilledStageJournal.count, 512)
    XCTAssertEqual(hex(spilledStageJournal.prefix(8)), "d9d505f920a163d7")
    try FileManager.default.copyItem(at: stageDB, to: crashDB)
    try FileManager.default.copyItem(at: stageJournal, to: crashJournal)
    _ = sqlite3_exec(db, "ROLLBACK;", nil, nil, nil)

    let crashStore = LibrarySQLiteStore(directory: crashDir)
    let crashRead = try await crashStore.read()
    XCTAssertEqual(crashRead, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))
    XCTAssertFalse(FileManager.default.fileExists(atPath: crashJournal.path))
    let crashRev = try await crashStore.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [migratedRow])
    )
    XCTAssertEqual(crashRev, 1)
    let crashReopened = try await LibrarySQLiteStore(directory: crashDir).read()
    XCTAssertEqual(crashReopened, .sqlite(userVersion: 1, revision: 0, rows: [migratedRow]))
  }

  func testConcurrentMigrationPreservesWinnerAndRejectsLoserAsStaleCommit() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let legacyURL = directory.appendingPathComponent("Library.json", isDirectory: false)
    let legacyBytes = Data(#"[{"id":"0A1B2C3D-4E5F-4678-9ABC-DEF012345678","title":"Legacy"}]"#.utf8)
    try legacyBytes.write(to: legacyURL, options: .atomic)

    let winner = LibrarySQLiteStore(directory: directory)
    let loser = LibrarySQLiteStore(directory: directory)
    let winnerInitial = try await winner.read()
    let loserInitial = try await loser.read()
    XCTAssertEqual(winnerInitial, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))
    XCTAssertEqual(loserInitial, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))

    let winnerRow = row(id: Self.guestOneID, rank: 10, title: "Winner Row")
    let loserRow = row(id: Self.guestTwoID, rank: 20, title: "Loser Row")

    let winnerRev = try await winner.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [winnerRow])
    )
    XCTAssertEqual(winnerRev, 1)

    // Losing migration must fail staleCommit and NEVER delete the winner's Library.sqlite.
    await expectError(.staleCommit) {
      _ = try await loser.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [loserRow])
      )
    }

    // Loser cannot blindly commit over unread winner state without reading first.
    await expectError(.staleCommit) {
      _ = try await loser.commit(
        LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [loserRow])
      )
    }
    await expectError(.staleCommit) {
      _ = try await loser.commit(
        LibraryCommitRequest(kind: .upsert, expectedRevision: 1, rows: [loserRow])
      )
    }

    // After reading, loser sees winner's intact database with strictly incremented revision.
    let loserReloaded = try await loser.read()
    XCTAssertEqual(loserReloaded, .sqlite(userVersion: 1, revision: 1, rows: [winnerRow]))
    XCTAssertEqual(try Data(contentsOf: legacyURL), legacyBytes)

    // External edit to Library.json between read and migrate must also fail staleCommit.
    let freshDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-legacy-drift-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: freshDir) }
    try FileManager.default.createDirectory(at: freshDir, withIntermediateDirectories: true)
    let freshLegacy = freshDir.appendingPathComponent("Library.json", isDirectory: false)
    try legacyBytes.write(to: freshLegacy, options: .atomic)
    let driftStore = LibrarySQLiteStore(directory: freshDir)
    _ = try await driftStore.read()
    try Data(#"[{"id":"0A1B2C3D-4E5F-4678-9ABC-DEF012345678","title":"Changed Externally"}]"#.utf8)
      .write(to: freshLegacy, options: .atomic)
    await expectError(.staleCommit) {
      _ = try await driftStore.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [winnerRow])
      )
    }
  }

  func testWALExternalEditFencingAndMandatoryReloadAfterStaleCommit() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    let initial = row(id: Self.guestOneID, rank: 10, title: "WAL Initial")

    var writer: OpaquePointer?
    var holdReader: OpaquePointer?
    defer {
      _ = sqlite3_exec(holdReader, "ROLLBACK;", nil, nil, nil)
      sqlite3_close_v2(holdReader)
      sqlite3_close_v2(writer)
    }
    XCTAssertEqual(sqlite3_open(sqliteURL.path, &writer), SQLITE_OK)
    XCTAssertEqual(
      sqlite3_exec(
        writer,
        """
        PRAGMA journal_mode = WAL;
        CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
        INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 10, X'\(hex(initial.body))');
        PRAGMA user_version = 1;
        """,
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )

    // Hold an open read snapshot so subsequent WAL commits stay uncheckpointed in -wal.
    XCTAssertEqual(
      sqlite3_open_v2(sqliteURL.path, &holdReader, SQLITE_OPEN_READONLY, nil),
      SQLITE_OK
    )
    XCTAssertEqual(
      sqlite3_exec(holdReader, "BEGIN DEFERRED; SELECT count(*) FROM stories;", nil, nil, nil),
      SQLITE_OK
    )

    let store = LibrarySQLiteStore(directory: directory)
    let walInitial = try await store.read()
    XCTAssertEqual(walInitial, .sqlite(userVersion: 1, revision: 0, rows: [initial]))

    let externalWALRow = row(id: Self.guestOneID, rank: 10, title: "WAL External Commit")
    XCTAssertEqual(
      sqlite3_exec(
        writer,
        "UPDATE stories SET body = X'\(hex(externalWALRow.body))' WHERE id = '\(Self.guestOneID)';",
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )

    // Stale commit must detect the uncheckpointed WAL edit and refuse to overwrite it.
    await expectError(.staleCommit) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [row(id: Self.guestOneID, rank: 10, title: "Stale Local Overwrite")]
        )
      )
    }

    // Blind commit without reload must remain blocked even if caller guesses revision 1.
    await expectError(.staleCommit) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 1,
          rows: [row(id: Self.guestOneID, rank: 10, title: "Blind Overwrite")]
        )
      )
    }

    // Reload sees the WAL edit with a strictly incremented revision, then commit succeeds.
    let walReloaded = try await store.read()
    XCTAssertEqual(walReloaded, .sqlite(userVersion: 1, revision: 1, rows: [externalWALRow]))
    let nextRow = row(id: Self.guestOneID, rank: 10, title: "Post-Reload WAL Save")
    let rev2 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 1, rows: [nextRow])
    )
    XCTAssertEqual(rev2, 2)

    // Preallocate a larger -wal, checkpoint PASSIVE without truncating, and verify same-size WAL edits are still fenced.
    let walURL = directory.appendingPathComponent("Library.sqlite-wal", isDirectory: false)
    let bulkBody = Data((#"{"id":"\#(Self.guestOneID)","pad":""# + String(repeating: "a", count: 16_000) + #""}"#).utf8)
    _ = sqlite3_exec(holdReader, "ROLLBACK;", nil, nil, nil)
    XCTAssertEqual(
      sqlite3_exec(
        writer,
        "UPDATE stories SET body = X'\(hex(bulkBody))' WHERE id = '\(Self.guestOneID)'; PRAGMA wal_checkpoint(PASSIVE);",
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )
    // Hold a reader so post-checkpoint WAL writes overwrite frames in place without growing -wal.
    XCTAssertEqual(
      sqlite3_exec(holdReader, "BEGIN DEFERRED; SELECT count(*) FROM stories;", nil, nil, nil),
      SQLITE_OK
    )
    let sameSizeRowA = row(id: Self.guestOneID, rank: 10, title: "Same Size WAL A")
    XCTAssertEqual(
      sqlite3_exec(
        writer,
        "UPDATE stories SET body = X'\(hex(sameSizeRowA.body))' WHERE id = '\(Self.guestOneID)';",
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )
    let sizeAfterRowA =
      (try FileManager.default.attributesOfItem(atPath: walURL.path)[.size] as? NSNumber)?.int64Value
    XCTAssertNotNil(sizeAfterRowA)
    guard case .sqlite(1, let revSameSizeA, let rowsA) = try await store.read() else {
      XCTFail("Expected v1 snapshot after first same-size WAL update")
      return
    }
    XCTAssertEqual(rowsA, [sameSizeRowA])

    let sameSizeRowB = row(id: Self.guestOneID, rank: 10, title: "Same Size WAL B")
    XCTAssertEqual(
      sqlite3_exec(
        writer,
        "UPDATE stories SET body = X'\(hex(sameSizeRowB.body))' WHERE id = '\(Self.guestOneID)';",
        nil,
        nil,
        nil
      ),
      SQLITE_OK
    )
    let sizeAfterSameSizeWrites =
      (try FileManager.default.attributesOfItem(atPath: walURL.path)[.size] as? NSNumber)?.int64Value
    XCTAssertEqual(sizeAfterSameSizeWrites, sizeAfterRowA)

    await expectError(.staleCommit) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: revSameSizeA,
          rows: [row(id: Self.guestOneID, rank: 10, title: "Stale Same Size Overwrite")]
        )
      )
    }
    let sameSizeReloaded = try await store.read()
    XCTAssertEqual(
      sameSizeReloaded,
      .sqlite(userVersion: 1, revision: revSameSizeA + 1, rows: [sameSizeRowB])
    )
  }

  func testWALSoloConsecutiveSavesAndPersistentReaderAutoCheckpoint() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    let walURL = directory.appendingPathComponent("Library.sqlite-wal", isDirectory: false)
    let initial = row(id: Self.guestOneID, rank: 10, title: "WAL Solo 0")

    try executeSQL(
      """
      PRAGMA journal_mode = WAL;
      CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 10, X'\(hex(initial.body))');
      PRAGMA user_version = 1;
      """
    )

    // 1. Solo WAL consecutive saves succeed without false staleCommit after last-connection close checkpoints.
    let soloStore = LibrarySQLiteStore(directory: directory)
    let soloInitial = try await soloStore.read()
    XCTAssertEqual(soloInitial, .sqlite(userVersion: 1, revision: 0, rows: [initial]))

    let soloRow1 = row(id: Self.guestOneID, rank: 10, title: "WAL Solo 1")
    let soloRev1 = try await soloStore.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [soloRow1])
    )
    XCTAssertEqual(soloRev1, 1)

    let soloRow2 = row(id: Self.guestOneID, rank: 10, title: "WAL Solo 2")
    let soloRev2 = try await soloStore.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 1, rows: [soloRow2])
    )
    XCTAssertEqual(soloRev2, 2)

    // External WAL open/commit/close with same byte length must still fence the next save as staleCommit.
    let externalRow = row(id: Self.guestOneID, rank: 10, title: "WAL Ext  3")
    try executeSQL(
      "UPDATE stories SET body = X'\(hex(externalRow.body))' WHERE id = '\(Self.guestOneID)';"
    )
    await expectError(.staleCommit) {
      _ = try await soloStore.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 2,
          rows: [row(id: Self.guestOneID, rank: 10, title: "Stale Solo")]
        )
      )
    }
    let soloReloaded = try await soloStore.read()
    XCTAssertEqual(soloReloaded, .sqlite(userVersion: 1, revision: 3, rows: [externalRow]))

    // 2. Persistent reader triggers bounded PASSIVE autocheckpoint so -wal stays bounded instead of growing forever.
    var reader: OpaquePointer?
    defer {
      _ = sqlite3_exec(reader, "ROLLBACK;", nil, nil, nil)
      sqlite3_close_v2(reader)
    }
    XCTAssertEqual(sqlite3_open_v2(sqliteURL.path, &reader, SQLITE_OPEN_READONLY, nil), SQLITE_OK)
    XCTAssertEqual(sqlite3_exec(reader, "SELECT count(*) FROM stories;", nil, nil, nil), SQLITE_OK)

    let boundedStore = LibrarySQLiteStore(directory: directory, walAutoCheckpointFrames: 2)
    let boundedInitial = try await boundedStore.read()
    XCTAssertEqual(boundedInitial, .sqlite(userVersion: 1, revision: 0, rows: [externalRow]))

    var expectedRev: Int64 = 0
    var maxWALSize: Int64 = 0
    for step in 1...6 {
      let body = Data((#"{"id":"\#(Self.guestOneID)","step":\#(step),"pad":""# + String(repeating: "x", count: 8_000) + #""}"#).utf8)
      let nextRev = try await boundedStore.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: expectedRev,
          rows: [StoredLibraryRow(id: Self.guestOneID, rank: 10, body: body)]
        )
      )
      XCTAssertEqual(nextRev, expectedRev + 1)
      expectedRev = nextRev
      let walSize =
        (try FileManager.default.attributesOfItem(atPath: walURL.path)[.size] as? NSNumber)?.int64Value ?? 0
      maxWALSize = max(maxWALSize, walSize)
    }
    // 6 uncheckpointed 8KB-body commits would exceed 70KB in -wal; autocheckpoint at 2 frames keeps -wal bounded.
    XCTAssertGreaterThan(maxWALSize, 0)
    XCTAssertLessThan(maxWALSize, 45_000)

    // With an active read snapshot blocking PASSIVE checkpoint, commits still finish non-blocking and coherent.
    XCTAssertEqual(
      sqlite3_exec(reader, "BEGIN DEFERRED; SELECT count(*) FROM stories;", nil, nil, nil),
      SQLITE_OK
    )
    let blockedRow = row(id: Self.guestOneID, rank: 10, title: "While Reader Active")
    let revWhileBlocked = try await boundedStore.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: expectedRev, rows: [blockedRow])
    )
    XCTAssertEqual(revWhileBlocked, expectedRev + 1)
    let finalRead = try await boundedStore.read()
    XCTAssertEqual(finalRead, .sqlite(userVersion: 1, revision: revWhileBlocked, rows: [blockedRow]))
  }

  func testDiskFullAndAbortedTransactionRollBackAtomicallyAndAllowRetry() async throws {
    let setup = LibrarySQLiteStore(directory: directory)
    _ = try await setup.read()
    let initial = row(id: Self.guestOneID, rank: 10, title: "Initial Safe")
    _ = try await setup.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [initial])
    )

    // Real SQLITE_FULL via PRAGMA max_page_count must roll back the whole transaction.
    let bounded = LibrarySQLiteStore(directory: directory, maxPageCount: 2)
    let snapshot = try await bounded.read()
    XCTAssertEqual(snapshot, .sqlite(userVersion: 1, revision: 0, rows: [initial]))

    let updatedFirst = row(id: Self.guestOneID, rank: 10, title: "Should Roll Back")
    let oversizedSecond = StoredLibraryRow(
      id: Self.guestTwoID,
      rank: 20,
      body: Data(repeating: 0x61, count: 24_000)
    )
    await expectError(.diskFull) {
      _ = try await bounded.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [updatedFirst, oversizedSecond]
        )
      )
    }

    // Revision must remain 0 and row 1 must retain its original bytes.
    let afterDiskFull = try await bounded.read()
    XCTAssertEqual(afterDiskFull, .sqlite(userVersion: 1, revision: 0, rows: [initial]))

    // Trigger-induced ABORT rolls back atomically and allows retry once cleared.
    try executeSQL(
      """
      CREATE TRIGGER fail_second BEFORE INSERT ON stories
      WHEN new.id = '\(Self.guestTwoID)'
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
      """
    )
    let store = LibrarySQLiteStore(directory: directory)
    _ = try await store.read()
    let second = row(id: Self.guestTwoID, rank: 20, title: "Second")
    await expectError(.unavailable) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [updatedFirst, second]
        )
      )
    }

    let afterAbort = try await LibrarySQLiteStore(directory: directory).read()
    XCTAssertEqual(afterAbort, .sqlite(userVersion: 1, revision: 0, rows: [initial]))

    try executeSQL("DROP TRIGGER fail_second")
    guard case .sqlite(1, let revAfterDrop, _) = try await store.read() else {
      XCTFail("Expected v1 snapshot after dropping trigger")
      return
    }
    let retryRevision = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: revAfterDrop, rows: [updatedFirst, second])
    )
    XCTAssertEqual(retryRevision, revAfterDrop + 1)
    let afterRetry = try await LibrarySQLiteStore(directory: directory).read()
    XCTAssertEqual(afterRetry, .sqlite(userVersion: 1, revision: 0, rows: [second, updatedFirst]))

    // Failed solo initial .migrate (maxPageCount = 1 -> diskFull) leaves Library.json intact and recovers cleanly after read().
    let failedMigrateDir = directory.appendingPathComponent("failed-migrate", isDirectory: true)
    try FileManager.default.createDirectory(at: failedMigrateDir, withIntermediateDirectories: true)
    let legacyURL = failedMigrateDir.appendingPathComponent("Library.json", isDirectory: false)
    let legacyBytes = Data(#"[{"id":"0A1B2C3D-4E5F-4678-9ABC-DEF012345678","title":"Legacy"}]"#.utf8)
    try legacyBytes.write(to: legacyURL, options: .atomic)

    let tinyStore = LibrarySQLiteStore(directory: failedMigrateDir, maxPageCount: 1)
    let tinyInitial = try await tinyStore.read()
    XCTAssertEqual(tinyInitial, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))
    await expectError(.diskFull) {
      _ = try await tinyStore.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [initial])
      )
    }
    XCTAssertEqual(try Data(contentsOf: legacyURL), legacyBytes)

    // Blind retry at rev 0 fails closed staleCommit until caller reloads.
    await expectError(.staleCommit) {
      _ = try await tinyStore.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [initial])
      )
    }
    let recoveryStore = LibrarySQLiteStore(directory: failedMigrateDir)
    let recoveryInitial = try await recoveryStore.read()
    XCTAssertEqual(recoveryInitial, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))
    let recoveryRev = try await recoveryStore.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [initial])
    )
    XCTAssertEqual(recoveryRev, 1)
    let recoveryReopened = try await LibrarySQLiteStore(directory: failedMigrateDir).read()
    XCTAssertEqual(recoveryReopened, .sqlite(userVersion: 1, revision: 0, rows: [initial]))
  }

  func testFailClosedOnCorruptBytesUnsupportedRevisionsBadSchemaAndRecovery() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)

    // 1. Corrupt random/sentinel bytes stay untouched and block commits.
    let damaged = Data(repeating: 0x07, count: 4096)
    try damaged.write(to: sqliteURL, options: .atomic)
    let store = LibrarySQLiteStore(directory: directory)
    await expectError(.corrupt) { _ = try await store.read() }
    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [])
      )
    }
    XCTAssertEqual(try Data(contentsOf: sqliteURL), damaged)

    // 2. Unsupported user_version (2 and -1) stays untouched and fails unsupportedRevision.
    for badVersion in [2, -1] {
      try FileManager.default.removeItem(at: sqliteURL)
      try executeSQL("PRAGMA user_version = \(badVersion);")
      let originalBytes = try Data(contentsOf: sqliteURL)
      await expectError(.unsupportedRevision) { _ = try await store.read() }
      await expectError(.unsupportedRevision) {
        _ = try await store.commit(
          LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [])
        )
      }
      XCTAssertEqual(try Data(contentsOf: sqliteURL), originalBytes)
    }

    // 3. user_version = 0 with existing/foreign tables, v1 bad schema, duplicates, and wrong column types fail corrupt.
    let corruptSQLCases = [
      "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);",
      "CREATE TABLE unrelated (x INTEGER NOT NULL);",
      "PRAGMA user_version = 1;",
      "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, body BLOB NOT NULL); PRAGMA user_version = 1;",
      """
      CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 2, X'7B7D');
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID.lowercased())', 1, X'7B7D');
      PRAGMA user_version = 1;
      """,
      """
      CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID)', 1, 'text-not-blob');
      PRAGMA user_version = 1;
      """,
    ]
    for sql in corruptSQLCases {
      try FileManager.default.removeItem(at: sqliteURL)
      try executeSQL(sql)
      await expectError(.corrupt) { _ = try await store.read() }
    }

    // 4. External repair recovers on next read and unblocks commits.
    try FileManager.default.removeItem(at: sqliteURL)
    guard case .sqlite(0, let recoveredRev, let recoveredRows) = try await store.read() else {
      XCTFail("Expected empty v0 snapshot after removing corrupt file")
      return
    }
    XCTAssertTrue(recoveredRows.isEmpty)
    let nextRev = try await store.commit(
      LibraryCommitRequest(
        kind: .migrate,
        expectedRevision: recoveredRev,
        rows: [row(id: Self.guestOneID, rank: 1, title: "Recovered")]
      )
    )
    XCTAssertEqual(nextRev, recoveredRev + 1)
  }

  func testRejectsSymlinksDirectoriesAndOversizedPayloads() async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let target = directory.appendingPathComponent("outside.bin", isDirectory: false)
    try Data("{}".utf8).write(to: target)

    // Symlink at store directory itself
    let linkedDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-library-symlink-dir-\(UUID().uuidString)", isDirectory: false)
    defer { try? FileManager.default.removeItem(at: linkedDir) }
    try FileManager.default.createSymbolicLink(at: linkedDir, withDestinationURL: directory)
    let linkedStore = LibrarySQLiteStore(directory: linkedDir)
    await expectError(.corrupt) { _ = try await linkedStore.read() }

    // Symlink at Library.sqlite
    let sqliteURL = directory.appendingPathComponent("Library.sqlite", isDirectory: false)
    try FileManager.default.createSymbolicLink(at: sqliteURL, withDestinationURL: target)
    let store = LibrarySQLiteStore(directory: directory, maxRowBytes: 64, maxSnapshotBytes: 128)
    await expectError(.corrupt) { _ = try await store.read() }
    try FileManager.default.removeItem(at: sqliteURL)

    // Directory at Library.sqlite
    try FileManager.default.createDirectory(at: sqliteURL, withIntermediateDirectories: true)
    await expectError(.corrupt) { _ = try await store.read() }
    try FileManager.default.removeItem(at: sqliteURL)

    // Symlink at Library.json
    let legacyURL = directory.appendingPathComponent("Library.json", isDirectory: false)
    try FileManager.default.createSymbolicLink(at: legacyURL, withDestinationURL: target)
    await expectError(.corrupt) { _ = try await store.read() }
    try FileManager.default.removeItem(at: legacyURL)

    // Oversized Library.json
    try Data(repeating: 0x20, count: 129).write(to: legacyURL, options: .atomic)
    await expectError(.corrupt) { _ = try await store.read() }
    try FileManager.default.removeItem(at: legacyURL)

    // Symlink at journal sidecar
    try executeSQL(
      "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL); PRAGMA user_version = 1;"
    )
    let journalURL = directory.appendingPathComponent("Library.sqlite-journal", isDirectory: false)
    try FileManager.default.createSymbolicLink(at: journalURL, withDestinationURL: target)
    await expectError(.corrupt) { _ = try await store.read() }
    try FileManager.default.removeItem(at: journalURL)

    // Oversized row on read and oversized commit payload
    let validStore = LibrarySQLiteStore(directory: directory, maxRowBytes: 64, maxSnapshotBytes: 128)
    _ = try await validStore.read()
    await expectError(.corrupt) {
      _ = try await validStore.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [StoredLibraryRow(id: Self.guestOneID, rank: 1, body: Data(repeating: 0x78, count: 65))]
        )
      )
    }

    // Seed a 100-byte row directly, then read with maxRowBytes: 64
    let largeStore = LibrarySQLiteStore(directory: directory)
    _ = try await largeStore.read()
    _ = try await largeStore.commit(
      LibraryCommitRequest(
        kind: .upsert,
        expectedRevision: 0,
        rows: [StoredLibraryRow(id: Self.guestOneID, rank: 1, body: Data(repeating: 0x78, count: 100))]
      )
    )
    await expectError(.corrupt) { _ = try await validStore.read() }
  }

  func testBridgeModuleEnforcesVersionedEnvelopesAndNeverLeaksPathsOrSecrets() throws {
    let secretSentinel = "synthetic-private-margin-9482"
    let store = LibrarySQLiteStore(directory: directory)
    let module = LyridLibraryStore(store: store)

    let emptyReply = callBridge { resolve, reject in
      module.readLibrary(resolve, reject: reject)
    }
    XCTAssertEqual(emptyReply["version"] as? Int, 1)
    XCTAssertEqual(emptyReply["kind"] as? String, "sqlite")
    XCTAssertEqual((emptyReply["userVersion"] as? NSNumber)?.int64Value, 0)
    XCTAssertEqual((emptyReply["revision"] as? NSNumber)?.int64Value, 0)
    XCTAssertEqual((emptyReply["rows"] as? [Any])?.count, 0)

    let validBody = Data(#"{"id":"9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D","note":"\#(secretSentinel)"}"#.utf8)
    let validBodyBase64 = validBody.base64EncodedString()

    // Malformed envelopes (including nil, non-dictionaries, and excess row counts) must resolve typed error replies without crashing, rejecting, or leaking input.
    let badInputs: [Any?] = [
      nil,
      "not-a-dictionary",
      [1, 2, 3],
      ["version": 2, "kind": "migrate", "expectedRevision": 0, "rows": []],
      ["version": 1, "kind": "delete", "expectedRevision": 0, "rows": []],
      ["version": 1, "kind": "migrate", "expectedRevision": 0, "rows": [], "extra": secretSentinel],
      ["version": 1, "kind": "migrate", "expectedRevision": NSNumber(value: true), "rows": []],
      ["version": 1, "kind": "migrate", "expectedRevision": NSNumber(value: -0.0), "rows": []],
      [
        "version": 1,
        "kind": "migrate",
        "expectedRevision": 0,
        "rows": [[
          "id": Self.guestTwoID.lowercased(),
          "rank": 1,
          "bodyBase64": validBodyBase64,
        ]],
      ],
      [
        "version": 1,
        "kind": "migrate",
        "expectedRevision": 0,
        "rows": [[
          "id": Self.guestTwoID,
          "rank": NSNumber(value: 1.5),
          "bodyBase64": validBodyBase64,
        ]],
      ],
      [
        "version": 1,
        "kind": "migrate",
        "expectedRevision": 0,
        "rows": [[
          "id": Self.guestTwoID,
          "rank": 1,
          "bodyBase64": "not-valid-base64!!!",
        ]],
      ],
      [
        "version": 1,
        "kind": "migrate",
        "expectedRevision": 0,
        "rows": [[
          "id": Self.guestTwoID,
          "rank": 1,
          "bodyBase64": "",
        ]],
      ],
    ]
    for bad in badInputs {
      let reply = callBridge { resolve, reject in
        module.commitLibrary(bad, resolve: resolve, reject: reject)
      }
      XCTAssertEqual(reply["version"] as? Int, 1)
      XCTAssertEqual(reply["kind"] as? String, "error")
      XCTAssertEqual(reply["code"] as? String, "corrupt")
      XCTAssertEqual(Set(reply.keys), ["version", "kind", "code"])
      XCTAssertFalse("\(reply)".contains(secretSentinel))
      XCTAssertFalse("\(reply)".contains(directory.path))
    }

    let cappedModule = LyridLibraryStore(store: LibrarySQLiteStore(directory: directory, maxRowCount: 1))
    _ = callBridge { resolve, reject in cappedModule.readLibrary(resolve, reject: reject) }
    let tooManyRowsReply = callBridge { resolve, reject in
      cappedModule.commitLibrary(
        [
          "version": 1,
          "kind": "migrate",
          "expectedRevision": 0,
          "rows": [
            ["id": Self.guestOneID, "rank": 1, "bodyBase64": validBodyBase64],
            ["id": Self.guestTwoID, "rank": 2, "bodyBase64": validBodyBase64],
          ],
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(tooManyRowsReply["kind"] as? String, "error")
    XCTAssertEqual(tooManyRowsReply["code"] as? String, "corrupt")

    // Valid migrate + read round-trip preserves exact bytes and rank.
    let migrateReply = callBridge { resolve, reject in
      module.commitLibrary(
        [
          "version": 1,
          "kind": "migrate",
          "expectedRevision": 0,
          "rows": [[
            "id": Self.guestTwoID,
            "rank": 42,
            "bodyBase64": validBodyBase64,
          ]],
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(migrateReply["version"] as? Int, 1)
    XCTAssertEqual(migrateReply["kind"] as? String, "committed")
    XCTAssertEqual((migrateReply["revision"] as? NSNumber)?.int64Value, 1)

    let staleReply = callBridge { resolve, reject in
      module.commitLibrary(
        [
          "version": 1,
          "kind": "upsert",
          "expectedRevision": 0,
          "rows": [[
            "id": Self.guestTwoID,
            "rank": 42,
            "bodyBase64": validBodyBase64,
          ]],
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(staleReply["kind"] as? String, "error")
    XCTAssertEqual(staleReply["code"] as? String, "stale_commit")
    XCTAssertFalse("\(staleReply)".contains(directory.path))

    let readReply = callBridge { resolve, reject in
      module.readLibrary(resolve, reject: reject)
    }
    XCTAssertEqual(readReply["version"] as? Int, 1)
    XCTAssertEqual(readReply["kind"] as? String, "sqlite")
    XCTAssertEqual((readReply["userVersion"] as? NSNumber)?.int64Value, 1)
    XCTAssertEqual((readReply["revision"] as? NSNumber)?.int64Value, 1)
    let rows = try XCTUnwrap(readReply["rows"] as? [[String: Any]])
    XCTAssertEqual(rows.count, 1)
    XCTAssertEqual(rows[0]["id"] as? String, Self.guestTwoID)
    XCTAssertEqual((rows[0]["rank"] as? NSNumber)?.int64Value, 42)
    XCTAssertEqual(rows[0]["bodyBase64"] as? String, validBodyBase64)
  }

  func testRestartAcrossProcesses() async throws {
    let environment = ProcessInfo.processInfo.environment
    guard let phase = environment["LYRID_LIBRARY_RESTART_PHASE"],
      let token = environment["LYRID_LIBRARY_RESTART_TOKEN"],
      !token.isEmpty,
      token.utf8.allSatisfy({
        ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A)
          || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2D || $0 == 0x5F
      })
    else { throw XCTSkip("Run with a seed phase and a restore phase in separate test processes") }

    let restartDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-library-restart-\(token)", isDirectory: true)
    let legacyURL = restartDir.appendingPathComponent("Library.json", isDirectory: false)
    let legacyBytes = Data(#"[{"id":"9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D","title":"Seed"}]"#.utf8)
    let pid = ProcessInfo.processInfo.processIdentifier

    if phase == "seed" {
      try? FileManager.default.removeItem(at: restartDir)
      try FileManager.default.createDirectory(at: restartDir, withIntermediateDirectories: true)
      try legacyBytes.write(to: legacyURL, options: .atomic)

      let store = LibrarySQLiteStore(directory: restartDir)
      let initial = try await store.read()
      XCTAssertEqual(initial, .legacyJson(userVersion: 0, revision: 0, payload: legacyBytes))

      let guest = row(id: Self.guestTwoID, rank: 40, title: "synthetic-process-\(pid)")
      let account = row(id: Self.accountID, rank: 35, title: "Hidden Account")
      let rev = try await store.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [guest, account])
      )
      XCTAssertEqual(rev, 1)
    } else {
      defer { try? FileManager.default.removeItem(at: restartDir) }
      let store = LibrarySQLiteStore(directory: restartDir)
      let restored = try await store.read()
      guard case .sqlite(let userVersion, let revision, let rows) = restored else {
        XCTFail("Expected sqlite v1 snapshot after process restart")
        return
      }
      XCTAssertEqual(userVersion, 1)
      XCTAssertEqual(revision, 0)
      XCTAssertEqual(rows.count, 2)
      XCTAssertEqual(rows[0].id, Self.guestTwoID)
      XCTAssertEqual(rows[0].rank, 40)
      let restoredTitle = String(decoding: rows[0].body, as: UTF8.self)
      XCTAssertTrue(restoredTitle.contains("synthetic-process-"))
      XCTAssertFalse(restoredTitle.contains("synthetic-process-\(pid)"))
      XCTAssertEqual(rows[1], row(id: Self.accountID, rank: 35, title: "Hidden Account"))
      XCTAssertEqual(try Data(contentsOf: legacyURL), legacyBytes)
    }
  }

  private func expectError(
    _ expected: LibrarySQLiteStore.StorageError,
    file: StaticString = #filePath,
    line: UInt = #line,
    _ work: () async throws -> Void
  ) async {
    do {
      try await work()
      XCTFail("Expected \(expected)", file: file, line: line)
    } catch let actual as LibrarySQLiteStore.StorageError {
      XCTAssertEqual(actual, expected, file: file, line: line)
    } catch {
      XCTFail("Unexpected error: \(error)", file: file, line: line)
    }
  }

  private func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  private func row(id: String, rank: Int64, title: String) -> StoredLibraryRow {
    StoredLibraryRow(
      id: id,
      rank: rank,
      body: Data(#"{"id":"\#(id)","title":"\#(title)"}"#.utf8)
    )
  }

  private func executeSQL(_ sql: String) throws {
    var database: OpaquePointer?
    defer { sqlite3_close_v2(database) }
    let path = directory.appendingPathComponent("Library.sqlite", isDirectory: false).path
    XCTAssertEqual(sqlite3_open(path, &database), SQLITE_OK)
    XCTAssertEqual(sqlite3_exec(database, sql, nil, nil, nil), SQLITE_OK)
  }

  private func callBridge(
    _ invoke: (@escaping RCTPromiseResolveBlock, @escaping RCTPromiseRejectBlock) -> Void
  ) -> [String: Any] {
    let completed = expectation(description: "bridge reply")
    var result: [String: Any] = [:]
    invoke(
      { raw in
        result = (raw as? [String: Any]) ?? [:]
        completed.fulfill()
      },
      { _, _, _ in
        XCTFail("Native library store must resolve typed error envelopes")
        completed.fulfill()
      }
    )
    wait(for: [completed], timeout: 5)
    return result
  }
}
