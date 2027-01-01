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

    let reloaded = try await store.read()
    XCTAssertEqual(reloaded, .sqlite(userVersion: 0, revision: 0, rows: []))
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

    let reopened = LibrarySQLiteStore(directory: directory)
    let restored = try await reopened.read()
    XCTAssertEqual(
      restored,
      .sqlite(userVersion: 1, revision: 0, rows: [rowHigh, rowAccount, rowLow])
    )

    await expectError(.corrupt) {
      _ = try await reopened.commit(
        LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [rowLow])
      )
    }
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

    let updatedGuest = row(id: Self.guestTwoID, rank: 40, title: "Guest Note Saved")
    let rev2 = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: rev1, rows: [updatedGuest])
    )
    XCTAssertEqual(rev2, 2)

    // Stale expectedRevision (behind and ahead) must fail closed without touching disk.
    for staleExpected: Int64 in [0, rev1, rev2 + 1] {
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
      .sqlite(userVersion: 1, revision: 0, rows: [updatedGuest, accountRow, twinRow])
    )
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
    let store = LibrarySQLiteStore(directory: directory)
    _ = try await store.read()
    try executeSQL(
      """
      CREATE TRIGGER fail_second BEFORE INSERT ON stories
      WHEN new.id = '\(Self.guestTwoID)'
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
      """
    )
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
    let retryRevision = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: 0, rows: [updatedFirst, second])
    )
    XCTAssertEqual(retryRevision, 1)
    let afterRetry = try await LibrarySQLiteStore(directory: directory).read()
    XCTAssertEqual(afterRetry, .sqlite(userVersion: 1, revision: 0, rows: [second, updatedFirst]))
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

    // 3. user_version = 0 with existing stories table, v1 bad schema, duplicates, and wrong column types fail corrupt.
    let corruptSQLCases = [
      "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);",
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

    // 4. Upsert fails closed if existing SQLite row has a case-variant ID collision.
    try FileManager.default.removeItem(at: sqliteURL)
    try executeSQL(
      """
      CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL);
      INSERT INTO stories (id, rank, body) VALUES ('\(Self.guestOneID.lowercased())', 1, X'7B7D');
      PRAGMA user_version = 1;
      """
    )
    _ = try await store.read()
    await expectError(.corrupt) {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: 0,
          rows: [row(id: Self.guestOneID, rank: 1, title: "Case Conflict")]
        )
      )
    }

    // 5. External repair recovers on next read and unblocks commits.
    try FileManager.default.removeItem(at: sqliteURL)
    let recovered = try await store.read()
    XCTAssertEqual(recovered, .sqlite(userVersion: 0, revision: 0, rows: []))
    let nextRev = try await store.commit(
      LibraryCommitRequest(
        kind: .migrate,
        expectedRevision: 0,
        rows: [row(id: Self.guestOneID, rank: 1, title: "Recovered")]
      )
    )
    XCTAssertEqual(nextRev, 1)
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

    // Malformed envelopes must resolve typed error replies without rejecting or leaking input.
    let badRequests: [NSDictionary] = [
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
    for bad in badRequests {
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
