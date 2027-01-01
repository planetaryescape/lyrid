import Foundation
import LyridEffect
import React
import Security
import XCTest

final class OfflineReaderSnapshotStoreTests: XCTestCase {
  private var directory: URL!
  private var keychain: FakeKeychainClient!

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-offline-snapshot-tests-\(UUID().uuidString)", isDirectory: true)
    keychain = FakeKeychainClient()
  }

  override func tearDownWithError() throws {
    if let directory {
      try? FileManager.default.removeItem(at: directory)
    }
  }

  private func makeStore(
    directory: URL? = nil,
    fileSystem: (any OfflineReaderFileSystem)? = nil,
    keychain: (any OfflineReaderKeychainClient)? = nil
  ) -> OfflineReaderSnapshotStore {
    OfflineReaderSnapshotStore(
      directory: directory ?? self.directory,
      fileSystem: fileSystem,
      keychain: keychain ?? self.keychain
    )
  }

  private func snapshot(
    origin: String = "https://read.example.org",
    handle: String? = nil,
    readerId: String = "reader_fixture_1",
    isOwner: Bool = true,
    lastVerifiedAtMs: Int64 = 1_700_000_000_000
  ) -> OfflineReaderSnapshotRecord {
    OfflineReaderSnapshotRecord(
      serverOrigin: origin,
      sessionHandle: handle ?? "server:\(origin)",
      readerId: readerId,
      isOwner: isOwner,
      lastVerifiedAtMs: lastVerifiedAtMs
    )
  }

  func testReactNativeModuleRegistration() {
    XCTAssertFalse(LyridOfflineReaderStore.requiresMainQueueSetup())
    XCTAssertEqual(LyridOfflineReaderStore.moduleName(), "LyridOfflineReaderStore")
    XCTAssertEqual(LyridOfflineReaderStore.protocolVersion, 1)
    XCTAssertEqual(LyridOfflineReaderStore.stateProtocolVersion, 2)
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains(where: { $0 === LyridOfflineReaderStore.self }),
      "LyridOfflineReaderStore must be registered with RCTGetModuleClasses()"
    )
  }

  func testPersistsOverwritesReopensAndProtectsAtRest() async throws {
    let store = makeStore()
    let origins = [
      "https://read.example.org",
      "https://read.example.org:8443",
      "https://[::1]:9443",
      "https://[fd00::1]:8443",
      "http://127.0.0.1:3210",
      "http://localhost:3107",
      "http://[::1]:3210",
    ]
    for origin in origins {
      let handle = "server:\(origin)"
      let empty = try await store.read(sessionHandle: handle)
      XCTAssertNil(empty)
      let emptyState = try await store.readState(sessionHandle: handle)
      XCTAssertEqual(emptyState, .none)

      let initial = snapshot(origin: origin, readerId: "reader_a", isOwner: false, lastVerifiedAtMs: 0)
      try await store.write(sessionHandle: handle, snapshot: initial)
      XCTAssertTrue(keychain.storedAccounts.isEmpty)

      let reopened = makeStore()
      let restored = try await reopened.read(sessionHandle: handle)
      XCTAssertEqual(restored, initial)
      let restoredState = try await reopened.readState(sessionHandle: handle)
      XCTAssertEqual(restoredState, .snapshot(initial))

      let updated = snapshot(
        origin: origin,
        readerId: "reader_b",
        isOwner: true,
        lastVerifiedAtMs: OfflineReaderSnapshotStore.maxSafeTimestampMs
      )
      try await reopened.write(sessionHandle: handle, snapshot: updated)
      let afterUpdate = try await store.read(sessionHandle: handle)
      XCTAssertEqual(afterUpdate, updated)

      let fileURL = store.fileURL(for: handle)
      let dirValues = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
      XCTAssertEqual(dirValues.isExcludedFromBackup, true)
      let fileValues = try fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
      XCTAssertEqual(fileValues.isExcludedFromBackup, true)

      #if !targetEnvironment(simulator)
      let fileAttrs = try FileManager.default.attributesOfItem(atPath: fileURL.path)
      XCTAssertEqual(fileAttrs[.protectionKey] as? FileProtectionType, .complete)
      let dirAttrs = try FileManager.default.attributesOfItem(atPath: directory.path)
      XCTAssertEqual(
        dirAttrs[.protectionKey] as? FileProtectionType,
        .completeUntilFirstUserAuthentication
      )
      #endif

      let raw = try Data(contentsOf: fileURL)
      let object = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
      XCTAssertEqual(
        Set(object.keys),
        ["serverOrigin", "sessionHandle", "readerId", "isOwner", "lastVerifiedAtMs"]
      )
    }
  }

  func testPreservesExistingValidV1SnapshotWithoutKeychainMigration() async throws {
    let store = makeStore()
    let record = snapshot(origin: "https://read.example.org", readerId: "reader_v1")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let rawV1 = Data(
      #"{"isOwner":true,"lastVerifiedAtMs":1700000000000,"readerId":"reader_v1","serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org"}"#
        .utf8
    )
    try rawV1.write(to: store.fileURL(for: record.sessionHandle), options: .atomic)

    let v1Read = try await store.read(sessionHandle: record.sessionHandle)
    XCTAssertEqual(v1Read, record)
    let stateRead = try await store.readState(sessionHandle: record.sessionHandle)
    XCTAssertEqual(stateRead, .snapshot(record))
    XCTAssertTrue(keychain.storedAccounts.isEmpty)
    XCTAssertEqual(try Data(contentsOf: store.fileURL(for: record.sessionHandle)), rawV1)
  }

  func testExactPerHandleIsolationAndIdempotentDeletion() async throws {
    let store = makeStore()
    let first = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let sameHostOtherPort = snapshot(origin: "https://read.example.org:8443", readerId: "reader_b")
    let otherServer = snapshot(origin: "https://other.example.org", readerId: "reader_c")

    try await store.write(sessionHandle: first.sessionHandle, snapshot: first)
    try await store.write(sessionHandle: sameHostOtherPort.sessionHandle, snapshot: sameHostOtherPort)
    try await store.write(sessionHandle: otherServer.sessionHandle, snapshot: otherServer)

    try await store.invalidate(sessionHandle: first.sessionHandle)
    let invalidatedFirst = try await store.readState(sessionHandle: first.sessionHandle)
    XCTAssertEqual(invalidatedFirst, .invalidated)
    let keptPortDuringInvalidation = try await store.readState(
      sessionHandle: sameHostOtherPort.sessionHandle
    )
    XCTAssertEqual(keptPortDuringInvalidation, .snapshot(sameHostOtherPort))
    let keptOtherDuringInvalidation = try await store.readState(
      sessionHandle: otherServer.sessionHandle
    )
    XCTAssertEqual(keptOtherDuringInvalidation, .snapshot(otherServer))

    try await store.clear(sessionHandle: first.sessionHandle)
    try await store.clear(sessionHandle: first.sessionHandle)

    let clearedFirst = try await store.readState(sessionHandle: first.sessionHandle)
    XCTAssertEqual(clearedFirst, .none)
    XCTAssertFalse(FileManager.default.fileExists(atPath: store.fileURL(for: first.sessionHandle).path))
    XCTAssertFalse(
      FileManager.default.fileExists(
        atPath: store.invalidationMarkerURL(for: first.sessionHandle).path
      )
    )
    let keptPort = try await store.read(sessionHandle: sameHostOtherPort.sessionHandle)
    XCTAssertEqual(keptPort, sameHostOtherPort)
    let keptOther = try await store.read(sessionHandle: otherServer.sessionHandle)
    XCTAssertEqual(keptOther, otherServer)
  }

  func testRejectsInvalidHandlesAndMismatchedOwnershipWithoutTouchingDisk() async throws {
    let store = makeStore()
    let valid = snapshot(origin: "https://read.example.org", readerId: "reader_keep")
    try await store.write(sessionHandle: valid.sessionHandle, snapshot: valid)

    let invalidHandles = [
      "",
      "server:",
      "https://read.example.org",
      "server:https://read.example.org/",
      "server:https://READ.example.org",
      "server:https://read.example.org:443",
      "server:http://localhost:80",
      "server:http://read.example.org",
      "server:http://127.0.0.2:3210",
      "server:http://[::ffff:127.0.0.1]:3210",
      "server:https://read.convex.cloud",
      "server:https://read.convex.site",
      "server:https://*.example.org",
      "server:https://.localhost",
      "server:https://localhost.",
      "server:https://a..example.org",
      "server:https://read.example.org:0",
      "server:https://read.example.org:08443",
      "server:https://read.example.org:",
      "server:https://user@read.example.org",
      "server:https://read.example.org/path",
      "server:https://read.example.org?q=1",
      "server:https://read.example.org#frag",
      "server:https://read%2eexample.org",
      "server:../escape",
    ]
    for badHandle in invalidHandles {
      do {
        _ = try await store.read(sessionHandle: badHandle)
        XCTFail("Read accepted invalid handle: \(badHandle)")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
      do {
        _ = try await store.readState(sessionHandle: badHandle)
        XCTFail("ReadState accepted invalid handle: \(badHandle)")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
      do {
        try await store.write(sessionHandle: badHandle, snapshot: valid)
        XCTFail("Write accepted invalid handle: \(badHandle)")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
      do {
        try await store.invalidate(sessionHandle: badHandle)
        XCTFail("Invalidate accepted invalid handle: \(badHandle)")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
      do {
        try await store.clear(sessionHandle: badHandle)
        XCTFail("Clear accepted invalid handle: \(badHandle)")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
    }

    let mismatchedSnapshots = [
      snapshot(origin: "https://other.example.org", handle: valid.sessionHandle),
      snapshot(origin: valid.serverOrigin, handle: "server:https://other.example.org"),
      snapshot(origin: valid.serverOrigin, readerId: ""),
      snapshot(origin: valid.serverOrigin, lastVerifiedAtMs: -1),
      snapshot(
        origin: valid.serverOrigin,
        lastVerifiedAtMs: OfflineReaderSnapshotStore.maxSafeTimestampMs + 1
      ),
    ]
    for badSnapshot in mismatchedSnapshots {
      do {
        try await store.write(sessionHandle: valid.sessionHandle, snapshot: badSnapshot)
        XCTFail("Write accepted mismatched or invalid snapshot")
      } catch OfflineReaderSnapshotStore.StorageError.invalidOwnership {}
    }

    let retained = try await store.read(sessionHandle: valid.sessionHandle)
    XCTAssertEqual(retained, valid)
    XCTAssertTrue(keychain.storedAccounts.isEmpty)
  }

  func testDetectsCorruptTamperedOversizedAndNonRegularFiles() async throws {
    let store = makeStore()
    let handle = "server:https://read.example.org"
    let fileURL = store.fileURL(for: handle)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

    let corruptPayloads: [Data] = [
      Data("not-json".utf8),
      Data("[]".utf8),
      Data(#"{"serverOrigin":"https://read.example.org"}"#.utf8),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":10,"token":"synthetic-jwt"}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":1,"lastVerifiedAtMs":10}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":10.5}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":true}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":-1}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","readerId":"","isOwner":true,"lastVerifiedAtMs":10}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://other.example.org","sessionHandle":"server:https://read.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":10}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://other.example.org","readerId":"r1","isOwner":true,"lastVerifiedAtMs":10}"#
          .utf8
      ),
      Data(repeating: 0x20, count: OfflineReaderSnapshotStore.maxSnapshotBytes + 1),
    ]

    for payload in corruptPayloads {
      try payload.write(to: fileURL, options: .atomic)
      do {
        _ = try await store.read(sessionHandle: handle)
        XCTFail("Read accepted corrupt payload")
      } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
      XCTAssertTrue(FileManager.default.fileExists(atPath: fileURL.path))
    }

    try FileManager.default.removeItem(at: fileURL)
    let target = directory.appendingPathComponent("other.json")
    try Data("{}".utf8).write(to: target)
    try FileManager.default.createSymbolicLink(at: fileURL, withDestinationURL: target)
    do {
      _ = try await store.read(sessionHandle: handle)
      XCTFail("Read accepted symlink")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
    try FileManager.default.removeItem(at: fileURL)

    try FileManager.default.createDirectory(at: fileURL, withIntermediateDirectories: true)
    do {
      _ = try await store.read(sessionHandle: handle)
      XCTFail("Read accepted directory")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
  }

  func testInvalidationMarkerFailureDomainsAndAmbiguousStatesFailClosed() async throws {
    let fs = FaultInjectingFileSystem()
    let store = makeStore(fileSystem: fs)
    let record = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let handle = record.sessionHandle
    let markerURL = store.invalidationMarkerURL(for: handle)
    try await store.invalidate(sessionHandle: handle)
    let account = try XCTUnwrap(keychain.storedAccounts.first)
    try await store.write(sessionHandle: handle, snapshot: record)

    // Keychain unavailable blocks stale file access.
    keychain.copyStatusOverride = errSecInteractionNotAllowed
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read succeeded while Keychain was unavailable")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    do {
      _ = try await store.read(sessionHandle: handle)
      XCTFail("v1 read succeeded while Keychain was unavailable")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.copyStatusOverride = nil

    // File marker unavailable blocks stale file access.
    fs.failMetadata = { url in url == markerURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES)) : nil }
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read succeeded while file marker metadata was unavailable")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failMetadata = nil

    // Explicit pending marker in Keychain wins even when file marker is unavailable.
    let pendingPayload = Data(
      #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","state":"pending","version":1}"#
        .utf8
    )
    keychain.setRaw(account: account, data: pendingPayload)
    fs.failMetadata = { url in url == markerURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EIO)) : nil }
    let invalidatedFromKeychain = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(invalidatedFromKeychain, .invalidated)
    let v1Invalidated = try await store.read(sessionHandle: handle)
    XCTAssertNil(v1Invalidated)
    fs.failMetadata = nil
    keychain.removeRaw(account: account)

    // Explicit pending marker on disk wins even when Keychain is unavailable.
    try pendingPayload.write(to: markerURL, options: .atomic)
    keychain.copyStatusOverride = errSecInteractionNotAllowed
    let invalidatedFromFile = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(invalidatedFromFile, .invalidated)
    keychain.copyStatusOverride = nil
    try FileManager.default.removeItem(at: markerURL)

    // Corrupt Keychain markers fail closed without leaking snapshot.
    let corruptKeychainPayloads: [Data?] = [
      nil,
      Data("not-json".utf8),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","state":"pending","version":true}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","state":"unknown","version":1}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://other.example.org","sessionHandle":"server:https://read.example.org","state":"pending","version":1}"#
          .utf8
      ),
      Data(
        #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","state":"pending","version":1,"extra":"x"}"#
          .utf8
      ),
    ]
    for bad in corruptKeychainPayloads {
      if let bad {
        keychain.setRaw(account: account, data: bad)
      } else {
        keychain.removeRaw(account: account)
        keychain.copyStatusOverride = errSecSuccess
      }
      do {
        _ = try await store.readState(sessionHandle: handle)
        XCTFail("Read accepted corrupt Keychain marker")
      } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
      keychain.copyStatusOverride = nil
    }

    // Valid cleared Keychain marker permits reading existing snapshot.
    let clearedPayload = Data(
      #"{"serverOrigin":"https://read.example.org","sessionHandle":"server:https://read.example.org","state":"cleared","version":1}"#
        .utf8
    )
    keychain.setRaw(account: account, data: clearedPayload)
    let allowedWithCleared = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(allowedWithCleared, .snapshot(record))
    keychain.removeRaw(account: account)

    // Corrupt file markers (including cleared state, symlink, directory, oversized) fail closed.
    let corruptFilePayloads: [Data] = [
      clearedPayload,
      Data("{}".utf8),
      Data(repeating: 0x20, count: OfflineReaderSnapshotStore.maxSnapshotBytes + 1),
    ]
    for bad in corruptFilePayloads {
      try bad.write(to: markerURL, options: .atomic)
      do {
        _ = try await store.readState(sessionHandle: handle)
        XCTFail("Read accepted corrupt file marker")
      } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
    }
    try FileManager.default.removeItem(at: markerURL)

    let target = directory.appendingPathComponent("marker-target.json")
    try pendingPayload.write(to: target, options: .atomic)
    try FileManager.default.createSymbolicLink(at: markerURL, withDestinationURL: target)
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read accepted symlink file marker")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
    try FileManager.default.removeItem(at: markerURL)

    try FileManager.default.createDirectory(at: markerURL, withIntermediateDirectories: true)
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read accepted directory file marker")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
    try FileManager.default.removeItem(at: markerURL)

    // Fixed invalidated path is presence-only: never reads payload, wins while Keychain unavailable,
    // and fails closed on stat error, symlink, or directory.
    let invalidatedURL = store.invalidatedFileURL(for: handle)
    try Data("unreadable-old-payload".utf8).write(to: invalidatedURL, options: .atomic)
    var readInvalidatedPayload = false
    fs.failRead = { url in
      if url == invalidatedURL {
        readInvalidatedPayload = true
        return NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
      }
      return nil
    }
    keychain.copyStatusOverride = errSecInteractionNotAllowed
    let invalidatedFromRenamed = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(invalidatedFromRenamed, .invalidated)
    let v1InvalidatedFromRenamed = try await store.read(sessionHandle: handle)
    XCTAssertNil(v1InvalidatedFromRenamed)
    XCTAssertFalse(readInvalidatedPayload)
    keychain.copyStatusOverride = nil
    fs.failRead = nil

    fs.failMetadata = { url in
      url == invalidatedURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES)) : nil
    }
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read succeeded while invalidated file metadata was unavailable")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failMetadata = nil
    try FileManager.default.removeItem(at: invalidatedURL)

    try FileManager.default.createSymbolicLink(at: invalidatedURL, withDestinationURL: target)
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read accepted symlink at invalidated path")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
    try FileManager.default.removeItem(at: invalidatedURL)

    try FileManager.default.createDirectory(at: invalidatedURL, withIntermediateDirectories: true)
    do {
      _ = try await store.readState(sessionHandle: handle)
      XCTFail("Read accepted directory at invalidated path")
    } catch OfflineReaderSnapshotStore.StorageError.corrupt {}
  }

  func testInvalidateSurvivesFileFailureAcrossReopenWithoutTruncation() async throws {
    let fs = FaultInjectingFileSystem()
    let store = makeStore(fileSystem: fs)
    let recordA = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let handle = recordA.sessionHandle
    try await store.write(sessionHandle: handle, snapshot: recordA)
    let originalBytes = try Data(contentsOf: store.fileURL(for: handle))

    fs.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    fs.failRemove = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) }
    fs.failRename = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) }
    do {
      try await store.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded despite file substrate failure")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}

    // Snapshot file was not destructively truncated in place.
    XCTAssertEqual(try Data(contentsOf: store.fileURL(for: handle)), originalBytes)

    // After process restart with recovered filesystem, Keychain marker blocks stale Owner A.
    let reopened = makeStore()
    let reopenedState = try await reopened.readState(sessionHandle: handle)
    XCTAssertEqual(reopenedState, .invalidated)
    let reopenedV1 = try await reopened.read(sessionHandle: handle)
    XCTAssertNil(reopenedV1)
  }

  func testInvalidateUsesAtomicRenameFallbackAndPreservesFailureSemantics() async throws {
    let fs = FaultInjectingFileSystem()
    let store = makeStore(fileSystem: fs)
    let recordA = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let handle = recordA.sessionHandle
    let snapshotURL = store.fileURL(for: handle)
    let invalidatedURL = store.invalidatedFileURL(for: handle)
    try await store.write(sessionHandle: handle, snapshot: recordA)

    // Keychain unavailable while filesystem works -> file marker persists across reopen.
    keychain.updateStatusOverride = errSecInteractionNotAllowed
    keychain.addStatusOverride = errSecInteractionNotAllowed
    do {
      try await store.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded despite Keychain failure")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.updateStatusOverride = nil
    keychain.addStatusOverride = nil

    let markerValues = try store.invalidationMarkerURL(for: handle).resourceValues(
      forKeys: [.isExcludedFromBackupKey]
    )
    XCTAssertEqual(markerValues.isExcludedFromBackup, true)

    let reopenedAfterKeychainFailure = makeStore()
    let stateAfterKeychainFailure = try await reopenedAfterKeychainFailure.readState(
      sessionHandle: handle
    )
    XCTAssertEqual(stateAfterKeychainFailure, .invalidated)

    // Both Keychain and file marker write fail (ENOSPC) -> atomic rename preserves .invalidated
    // without creating markerless .none or exposing the old payload.
    try await reopenedAfterKeychainFailure.write(sessionHandle: handle, snapshot: recordA)
    let diskFullFS = FaultInjectingFileSystem()
    diskFullFS.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    let diskFullStore = makeStore(fileSystem: diskFullFS)
    keychain.updateStatusOverride = errSecInteractionNotAllowed
    keychain.addStatusOverride = errSecInteractionNotAllowed
    do {
      try await diskFullStore.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded despite marker write failures")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.updateStatusOverride = nil
    keychain.addStatusOverride = nil

    XCTAssertFalse(FileManager.default.fileExists(atPath: snapshotURL.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let renamedValues = try invalidatedURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(renamedValues.isExcludedFromBackup, true)

    let reopenedAfterRename = makeStore()
    let stateAfterRename = try await reopenedAfterRename.readState(sessionHandle: handle)
    XCTAssertEqual(stateAfterRename, .invalidated)
    let v1AfterRename = try await reopenedAfterRename.read(sessionHandle: handle)
    XCTAssertNil(v1AfterRename)
    let bridgeAfterRename = LyridOfflineReaderStore(store: reopenedAfterRename)
    let bridgeReply = callBridge { resolve, reject in
      bridgeAfterRename.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(bridgeReply["version"] as? Int, 2)
    XCTAssertEqual(bridgeReply["kind"] as? String, "invalidated")
    XCTAssertNil(bridgeReply["snapshot"])

    // Keychain succeeds while file marker fails (ENOSPC) -> rename still creates disk redundancy.
    try await reopenedAfterRename.write(sessionHandle: handle, snapshot: recordA)
    do {
      try await diskFullStore.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded despite file marker write failure")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    XCTAssertFalse(FileManager.default.fileExists(atPath: snapshotURL.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: invalidatedURL.path))
    XCTAssertFalse(keychain.storedAccounts.isEmpty)

    // Keychain, file marker, and rename all fail -> snapshot is NOT unlinked (no accidental .none).
    try await reopenedAfterRename.write(sessionHandle: handle, snapshot: recordA)
    let originalBytes = try Data(contentsOf: snapshotURL)
    let blockedFS = FaultInjectingFileSystem()
    blockedFS.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    blockedFS.failRename = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(EROFS)) }
    let blockedStore = makeStore(fileSystem: blockedFS)
    keychain.updateStatusOverride = errSecInteractionNotAllowed
    keychain.addStatusOverride = errSecInteractionNotAllowed
    do {
      try await blockedStore.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded when no durable mutation was possible")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.updateStatusOverride = nil
    keychain.addStatusOverride = nil

    XCTAssertEqual(try Data(contentsOf: snapshotURL), originalBytes)
    XCTAssertFalse(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let stateWhenAllFailed = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(stateWhenAllFailed, .snapshot(recordA))

    // Cookie-only state (no prior snapshot) when all marker writes fail preserves typed failure
    // and keeps .none without manufacturing an invalidated file.
    try await makeStore().clear(sessionHandle: handle)
    keychain.updateStatusOverride = errSecInteractionNotAllowed
    keychain.addStatusOverride = errSecInteractionNotAllowed
    do {
      try await blockedStore.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded on cookie-only state when all markers failed")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.updateStatusOverride = nil
    keychain.addStatusOverride = nil

    XCTAssertFalse(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let cookieOnlyState = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(cookieOnlyState, .none)
  }

  func testClearPreservesInvalidationOnRemovalFailureAndFallsBackOnKeychainDeleteFailure()
    async throws
  {
    let fs = FaultInjectingFileSystem()
    let store = makeStore(fileSystem: fs)
    let recordA = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let handle = recordA.sessionHandle
    let snapshotURL = store.fileURL(for: handle)
    let markerURL = store.invalidationMarkerURL(for: handle)
    let invalidatedURL = store.invalidatedFileURL(for: handle)
    try await store.write(sessionHandle: handle, snapshot: recordA)

    // Direct v1 clear when snapshot unlink fails records pending invalidation before throwing.
    fs.failRemove = { url in url == snapshotURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil }
    do {
      try await store.clear(sessionHandle: handle)
      XCTFail("Clear succeeded when snapshot unlink failed")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failRemove = nil

    let reopenedAfterSnapshotUnlinkFail = makeStore()
    let stateAfterSnapshotUnlinkFail = try await reopenedAfterSnapshotUnlinkFail.readState(
      sessionHandle: handle
    )
    XCTAssertEqual(stateAfterSnapshotUnlinkFail, .invalidated)

    // If file marker removal fails after snapshot is gone, Keychain marker must stay pending.
    try FileManager.default.removeItem(at: snapshotURL)
    fs.failRemove = { url in url == markerURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil }
    let deleteCallsBeforeClear = keychain.deleteCalls
    do {
      try await store.clear(sessionHandle: handle)
      XCTFail("Clear succeeded when file marker unlink failed")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failRemove = nil
    XCTAssertEqual(keychain.deleteCalls, deleteCallsBeforeClear)

    // If renamed invalidated file removal fails, Keychain marker must stay pending.
    try Data("renamed".utf8).write(to: invalidatedURL, options: .atomic)
    fs.failRemove = { url in url == invalidatedURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil }
    let deleteCallsBeforeInvalidatedClear = keychain.deleteCalls
    do {
      try await store.clear(sessionHandle: handle)
      XCTFail("Clear succeeded when invalidated file unlink failed")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failRemove = nil
    XCTAssertEqual(keychain.deleteCalls, deleteCallsBeforeInvalidatedClear)
    let stillInvalidatedFromRenamed = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(stillInvalidatedFromRenamed, .invalidated)

    // When all files are removed and Keychain delete fails, fallback update clears marker.
    keychain.deleteStatusOverride = errSecIO
    try await store.clear(sessionHandle: handle)
    keychain.deleteStatusOverride = nil
    XCTAssertFalse(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let clearedState = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(clearedState, .none)

    // When both Keychain delete and fallback update fail, clear throws and marker stays pending.
    try await store.invalidate(sessionHandle: handle)
    keychain.deleteStatusOverride = errSecIO
    keychain.updateStatusOverride = errSecIO
    do {
      try await store.clear(sessionHandle: handle)
      XCTFail("Clear succeeded when Keychain delete and update both failed")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.deleteStatusOverride = nil
    keychain.updateStatusOverride = nil
    let stillInvalidated = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(stillInvalidated, .invalidated)
  }

  func testWriteKeepsInvalidationOnDiskFailureAndRecoversWithKeychainFallback() async throws {
    let fs = FaultInjectingFileSystem()
    let store = makeStore(fileSystem: fs)
    let recordA = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let recordB = snapshot(origin: "https://read.example.org", readerId: "reader_b", isOwner: false)
    let handle = recordA.sessionHandle

    // Same-owner refresh write failure preserves existing valid snapshot untouched.
    try await store.write(sessionHandle: handle, snapshot: recordA)
    fs.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    do {
      try await store.write(
        sessionHandle: handle,
        snapshot: snapshot(origin: "https://read.example.org", readerId: "reader_a", lastVerifiedAtMs: 99)
      )
      XCTFail("Write succeeded under disk full")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failWrite = nil
    let preservedA = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(preservedA, .snapshot(recordA))

    // Failed replacement write after invalidation leaves invalidation active.
    try await store.invalidate(sessionHandle: handle)
    fs.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    do {
      try await store.write(sessionHandle: handle, snapshot: recordB)
      XCTFail("Replacement write succeeded under disk full")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failWrite = nil
    let stillInvalidated = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(stillInvalidated, .invalidated)

    // Replacement write fails closed if Keychain marker cannot be deleted or updated.
    keychain.deleteStatusOverride = errSecIO
    keychain.updateStatusOverride = errSecIO
    do {
      try await store.write(sessionHandle: handle, snapshot: recordB)
      XCTFail("Replacement write succeeded while Keychain remained locked")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    keychain.deleteStatusOverride = nil
    keychain.updateStatusOverride = nil
    let blockedUntilCleared = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(blockedUntilCleared, .invalidated)

    // Replacement write succeeds via Keychain update fallback when SecItemDelete fails.
    keychain.deleteStatusOverride = errSecIO
    try await store.write(sessionHandle: handle, snapshot: recordB)
    keychain.deleteStatusOverride = nil
    let restoredB = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(restoredB, .snapshot(recordB))

    // Replacement ordering over a renamed invalidated file: write snapshot first, then remove
    // invalidated file before clearing Keychain. Failure to remove invalidated file keeps reads closed.
    let invalidatedURL = store.invalidatedFileURL(for: handle)
    fs.failWrite = { _ in NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) }
    do {
      try await store.invalidate(sessionHandle: handle)
      XCTFail("Invalidate succeeded despite file marker write failure")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failWrite = nil
    XCTAssertTrue(FileManager.default.fileExists(atPath: invalidatedURL.path))

    fs.failRemove = { url in url == invalidatedURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil }
    let deleteCallsBeforeWrite = keychain.deleteCalls
    do {
      try await store.write(sessionHandle: handle, snapshot: recordA)
      XCTFail("Replacement write succeeded while invalidated file remained")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
    fs.failRemove = nil
    XCTAssertEqual(keychain.deleteCalls, deleteCallsBeforeWrite)
    let closedWhileRenamedSurvives = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(closedWhileRenamedSurvives, .invalidated)

    try await store.write(sessionHandle: handle, snapshot: recordA)
    XCTAssertFalse(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let restoredAfterCleanup = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(restoredAfterCleanup, .snapshot(recordA))
  }

  func testKeychainUpsertRetriesUpdateOnDuplicateItemRace() async throws {
    let store = makeStore()
    let handle = "server:https://read.example.org"
    keychain.simulateDuplicateRaceOnce = true
    try await store.invalidate(sessionHandle: handle)
    let state = try await makeStore().readState(sessionHandle: handle)
    XCTAssertEqual(state, .invalidated)
  }

  func testReportsUnavailableWhenStoragePathCannotBeCreated() async throws {
    let blockingFile = directory.appendingPathComponent("not-a-directory")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try Data("occupied".utf8).write(to: blockingFile)
    let store = makeStore(
      directory: blockingFile.appendingPathComponent("nested", isDirectory: true)
    )
    let record = snapshot()
    do {
      try await store.write(sessionHandle: record.sessionHandle, snapshot: record)
      XCTFail("Write succeeded under an unwritable parent path")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
  }

  func testBridgeModuleEnforcesV1AndOptInV2EnvelopesWithoutLeakingDetails() throws {
    let store = makeStore()
    let module = LyridOfflineReaderStore(store: store)
    let handle = "server:https://read.example.org"

    let noneReply = callBridge { resolve, reject in
      module.readOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(noneReply["version"] as? Int, 1)
    XCTAssertEqual(noneReply["kind"] as? String, "none")

    let v2NoneReply = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v2NoneReply["version"] as? Int, 2)
    XCTAssertEqual(v2NoneReply["kind"] as? String, "none")

    let extraFieldReply = callBridge { resolve, reject in
      module.writeOfflineReader(
        handle,
        snapshot: [
          "serverOrigin": "https://read.example.org",
          "sessionHandle": handle,
          "readerId": "reader_1",
          "isOwner": true,
          "lastVerifiedAtMs": 1_700_000_000_000,
          "token": "synthetic-secret-token",
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(extraFieldReply["version"] as? Int, 1)
    XCTAssertEqual(extraFieldReply["kind"] as? String, "error")
    XCTAssertEqual(extraFieldReply["code"] as? String, "corrupt")
    XCTAssertFalse("\(extraFieldReply)".contains("synthetic-secret-token"))

    let wrongBoolReply = callBridge { resolve, reject in
      module.writeOfflineReader(
        handle,
        snapshot: [
          "serverOrigin": "https://read.example.org",
          "sessionHandle": handle,
          "readerId": "reader_1",
          "isOwner": NSNumber(value: 1),
          "lastVerifiedAtMs": 1_700_000_000_000,
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(wrongBoolReply["code"] as? String, "corrupt")

    let writeReply = callBridge { resolve, reject in
      module.writeOfflineReader(
        handle,
        snapshot: [
          "serverOrigin": "https://read.example.org",
          "sessionHandle": handle,
          "readerId": "reader_1",
          "isOwner": true,
          "lastVerifiedAtMs": 1_700_000_000_000,
        ],
        resolve: resolve,
        reject: reject
      )
    }
    XCTAssertEqual(writeReply["version"] as? Int, 1)
    XCTAssertEqual(writeReply["kind"] as? String, "ok")

    let readReply = callBridge { resolve, reject in
      module.readOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(readReply["version"] as? Int, 1)
    XCTAssertEqual(readReply["kind"] as? String, "snapshot")
    let payload = try XCTUnwrap(readReply["snapshot"] as? [String: Any])
    XCTAssertEqual(payload["serverOrigin"] as? String, "https://read.example.org")
    XCTAssertEqual(payload["sessionHandle"] as? String, handle)
    XCTAssertEqual(payload["readerId"] as? String, "reader_1")
    XCTAssertEqual(payload["isOwner"] as? Bool, true)
    XCTAssertEqual((payload["lastVerifiedAtMs"] as? NSNumber)?.int64Value, 1_700_000_000_000)

    let v2ReadReply = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v2ReadReply["version"] as? Int, 2)
    XCTAssertEqual(v2ReadReply["kind"] as? String, "snapshot")

    let invalidateReply = callBridge { resolve, reject in
      module.invalidateOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(invalidateReply["version"] as? Int, 2)
    XCTAssertEqual(invalidateReply["kind"] as? String, "ok")

    let v1AfterInvalidate = callBridge { resolve, reject in
      module.readOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v1AfterInvalidate["version"] as? Int, 1)
    XCTAssertEqual(v1AfterInvalidate["kind"] as? String, "none")

    let v2AfterInvalidate = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v2AfterInvalidate["version"] as? Int, 2)
    XCTAssertEqual(v2AfterInvalidate["kind"] as? String, "invalidated")

    let invalidHandleInvalidate = callBridge { resolve, reject in
      module.invalidateOfflineReader("server:../escape", resolve: resolve, reject: reject)
    }
    XCTAssertEqual(invalidHandleInvalidate["version"] as? Int, 2)
    XCTAssertEqual(invalidHandleInvalidate["kind"] as? String, "error")
    XCTAssertEqual(invalidHandleInvalidate["code"] as? String, "corrupt")

    keychain.copyStatusOverride = errSecInteractionNotAllowed
    let v2InvalidatedWhileKeychainLocked = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v2InvalidatedWhileKeychainLocked["version"] as? Int, 2)
    XCTAssertEqual(v2InvalidatedWhileKeychainLocked["kind"] as? String, "invalidated")
    keychain.copyStatusOverride = nil

    let clearReply = callBridge { resolve, reject in
      module.clearOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(clearReply["version"] as? Int, 1)
    XCTAssertEqual(clearReply["kind"] as? String, "ok")

    let afterClear = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(afterClear["version"] as? Int, 2)
    XCTAssertEqual(afterClear["kind"] as? String, "none")

    keychain.copyStatusOverride = errSecInteractionNotAllowed
    let v2Unavailable = callBridge { resolve, reject in
      module.readOfflineReaderState(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(v2Unavailable["version"] as? Int, 2)
    XCTAssertEqual(v2Unavailable["kind"] as? String, "error")
    XCTAssertEqual(v2Unavailable["code"] as? String, "unavailable")
    keychain.copyStatusOverride = nil
  }

  func testInvalidationAcrossProcesses() async throws {
    let environment = ProcessInfo.processInfo.environment
    guard let phase = environment["LYRID_INVALIDATION_RESTART_PHASE"],
      let failure = environment["LYRID_INVALIDATION_RESTART_FAILURE"]
    else {
      throw XCTSkip("Run seed, invalidate and restore in separate processes for filesystem and keychain failures")
    }
    guard ["filesystem", "keychain", "rename"].contains(failure),
      ["seed", "invalidate", "restore"].contains(phase)
    else {
      XCTFail("Unknown synthetic restart phase or failure")
      return
    }
    let origin = "https://offline-invalidation-\(failure).invalid"
    let handle = "server:\(origin)"
    let store = try OfflineReaderSnapshotStore()
    let snapshotURL = store.fileURL(for: handle)
    let markerURL = store.invalidationMarkerURL(for: handle)
    let invalidatedURL = store.invalidatedFileURL(for: handle)
    let pid = ProcessInfo.processInfo.processIdentifier
    if phase == "seed" {
      try await store.clear(sessionHandle: handle)
      try await store.write(
        sessionHandle: handle,
        snapshot: snapshot(origin: origin, readerId: "synthetic-process-\(pid)")
      )
      return
    }
    let evidenceURL = phase == "restore" && failure == "rename" ? invalidatedURL : snapshotURL
    let originalBytes = try Data(contentsOf: evidenceURL)
    let original = try OfflineReaderSnapshotStore.parseSnapshotObject(
      JSONSerialization.jsonObject(with: originalBytes),
      expectedSessionHandle: handle
    )
    XCTAssertTrue(original.readerId.hasPrefix("synthetic-process-"))
    XCTAssertNotEqual(original.readerId, "synthetic-process-\(pid)")
    if phase == "invalidate" {
      let seededState = try await store.readState(sessionHandle: handle)
      XCTAssertEqual(seededState, .snapshot(original))
      let fs = FaultInjectingFileSystem()
      fs.failRemove = { url in
        url == snapshotURL ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil
      }
      fs.failWrite = { url in
        failure == "filesystem" || failure == "rename" || url == snapshotURL
          ? NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)) : nil
      }
      fs.failRename = { _ in
        failure == "filesystem" ? NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)) : nil
      }
      let unavailableKeychain = FakeKeychainClient()
      unavailableKeychain.updateStatusOverride = errSecInteractionNotAllowed
      unavailableKeychain.addStatusOverride = errSecInteractionNotAllowed
      let failingStore = OfflineReaderSnapshotStore(
        directory: snapshotURL.deletingLastPathComponent(),
        fileSystem: fs,
        keychain: failure == "keychain" || failure == "rename" ? unavailableKeychain : nil
      )
      do {
        try await failingStore.invalidate(sessionHandle: handle)
        XCTFail("Invalidate succeeded despite injected substrate failure")
      } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
      do {
        try await failingStore.write(
          sessionHandle: handle,
          snapshot: snapshot(origin: origin, readerId: "synthetic-replacement-\(pid)")
        )
        XCTFail("Replacement succeeded despite injected filesystem failure")
      } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
      if failure == "rename" {
        XCTAssertFalse(FileManager.default.fileExists(atPath: snapshotURL.path))
        XCTAssertEqual(try Data(contentsOf: invalidatedURL), originalBytes)
        let renamedValues = try invalidatedURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(renamedValues.isExcludedFromBackup, true)
      } else {
        XCTAssertEqual(try Data(contentsOf: snapshotURL), originalBytes)
      }
      XCTAssertEqual(
        FileManager.default.fileExists(atPath: markerURL.path),
        failure == "keychain"
      )
      let state = try await failingStore.readState(sessionHandle: handle)
      XCTAssertEqual(state, .invalidated)
      return
    }
    let restoredState = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(restoredState, .invalidated)
    let legacyRead = try await store.read(sessionHandle: handle)
    XCTAssertNil(legacyRead)
    if failure == "rename" {
      XCTAssertFalse(FileManager.default.fileExists(atPath: snapshotURL.path))
      XCTAssertEqual(try Data(contentsOf: invalidatedURL), originalBytes)
    } else {
      XCTAssertEqual(try Data(contentsOf: snapshotURL), originalBytes)
    }
    try await store.clear(sessionHandle: handle)
    XCTAssertFalse(FileManager.default.fileExists(atPath: invalidatedURL.path))
    let clearedState = try await store.readState(sessionHandle: handle)
    XCTAssertEqual(clearedState, .none)
  }

  func testRestartAcrossProcesses() async throws {
    let environment = ProcessInfo.processInfo.environment
    guard let phase = environment["LYRID_SNAPSHOT_RESTART_PHASE"],
      let handle = environment["LYRID_SNAPSHOT_RESTART_HANDLE"],
      let origin = OfflineReaderSnapshotStore.canonicalOrigin(forSessionHandle: handle)
    else { throw XCTSkip("Run with a seed phase and a restore phase in separate test processes") }
    let store = try OfflineReaderSnapshotStore()
    let pid = ProcessInfo.processInfo.processIdentifier
    if phase == "seed" {
      try await store.clear(sessionHandle: handle)
      let seeded = snapshot(
        origin: origin,
        handle: handle,
        readerId: "synthetic-process-\(pid)",
        isOwner: true,
        lastVerifiedAtMs: 1_700_000_000_420
      )
      try await store.write(sessionHandle: handle, snapshot: seeded)
      let fileValues = try store.fileURL(for: handle).resourceValues(
        forKeys: [.isExcludedFromBackupKey]
      )
      XCTAssertEqual(fileValues.isExcludedFromBackup, true)
    } else {
      do {
        let loaded = try await store.read(sessionHandle: handle)
        let restored = try XCTUnwrap(loaded)
        XCTAssertEqual(restored.serverOrigin, origin)
        XCTAssertEqual(restored.sessionHandle, handle)
        XCTAssertTrue(restored.readerId.hasPrefix("synthetic-process-"))
        XCTAssertNotEqual(restored.readerId, "synthetic-process-\(pid)")
        XCTAssertTrue(restored.isOwner)
        XCTAssertEqual(restored.lastVerifiedAtMs, 1_700_000_000_420)
      } catch {
        try? await store.clear(sessionHandle: handle)
        throw error
      }
      try await store.clear(sessionHandle: handle)
      let afterClear = try await store.read(sessionHandle: handle)
      XCTAssertNil(afterClear)
    }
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
        XCTFail("Native offline reader store must resolve typed error envelopes")
        completed.fulfill()
      }
    )
    wait(for: [completed], timeout: 5)
    return result
  }
}

private final class FakeKeychainClient: OfflineReaderKeychainClient, @unchecked Sendable {
  private let lock = NSLock()
  private var items: [String: Data] = [:]
  var copyStatusOverride: OSStatus?
  var addStatusOverride: OSStatus?
  var updateStatusOverride: OSStatus?
  var deleteStatusOverride: OSStatus?
  var simulateDuplicateRaceOnce = false
  private(set) var deleteCalls = 0

  var storedAccounts: Set<String> {
    lock.lock()
    defer { lock.unlock() }
    return Set(items.keys)
  }

  func setRaw(account: String, data: Data) {
    lock.lock()
    defer { lock.unlock() }
    items[account] = data
  }

  func removeRaw(account: String) {
    lock.lock()
    defer { lock.unlock() }
    items.removeValue(forKey: account)
  }

  func copyMatching(service: String, account: String) -> (status: OSStatus, data: Data?) {
    lock.lock()
    defer { lock.unlock() }
    if let override = copyStatusOverride {
      return (override, nil)
    }
    guard let data = items[account] else {
      return (errSecItemNotFound, nil)
    }
    return (errSecSuccess, data)
  }

  func add(service: String, account: String, data: Data) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    if simulateDuplicateRaceOnce {
      simulateDuplicateRaceOnce = false
      items[account] = Data("raced".utf8)
      return errSecDuplicateItem
    }
    if let override = addStatusOverride {
      return override
    }
    if items[account] != nil {
      return errSecDuplicateItem
    }
    items[account] = data
    return errSecSuccess
  }

  func update(service: String, account: String, data: Data) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    if let override = updateStatusOverride {
      return override
    }
    guard items[account] != nil else {
      return errSecItemNotFound
    }
    items[account] = data
    return errSecSuccess
  }

  func delete(service: String, account: String) -> OSStatus {
    lock.lock()
    defer { lock.unlock() }
    deleteCalls += 1
    if let override = deleteStatusOverride {
      return override
    }
    guard items.removeValue(forKey: account) != nil else {
      return errSecItemNotFound
    }
    return errSecSuccess
  }
}

private final class FaultInjectingFileSystem: OfflineReaderFileSystem, @unchecked Sendable {
  private let lock = NSLock()
  var failMetadata: ((URL) -> Error?)?
  var failRead: ((URL) -> Error?)?
  var failWrite: ((URL) -> Error?)?
  var failRename: ((URL) -> Error?)?
  var failRemove: ((URL) -> Error?)?

  func metadata(at url: URL) throws -> OfflineReaderFileMetadata {
    if let error = currentError({ failMetadata?(url) }) { throw error }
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
    if let error = currentError({ failRead?(url) }) { throw error }
    return try Data(contentsOf: url)
  }

  func writeProtectedAtomic(_ data: Data, to url: URL, creatingDirectory directory: URL) throws {
    if let error = currentError({ failWrite?(url) }) { throw error }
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
    if let error = currentError({ failRename?(source) }) { throw error }
    guard Darwin.rename(source.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  func removeItem(at url: URL) throws {
    if let error = currentError({ failRemove?(url) }) { throw error }
    try FileManager.default.removeItem(at: url)
  }

  private func currentError(_ block: () -> Error?) -> Error? {
    lock.lock()
    defer { lock.unlock() }
    return block()
  }
}
