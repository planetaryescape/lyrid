import Foundation
import LyridEffect
import React
import XCTest

final class OfflineReaderSnapshotStoreTests: XCTestCase {
  private var directory: URL!

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-offline-snapshot-tests-\(UUID().uuidString)", isDirectory: true)
  }

  override func tearDownWithError() throws {
    if let directory {
      try? FileManager.default.removeItem(at: directory)
    }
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
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains(where: { $0 === LyridOfflineReaderStore.self }),
      "LyridOfflineReaderStore must be registered with RCTGetModuleClasses()"
    )
  }

  func testPersistsOverwritesReopensAndProtectsAtRest() async throws {
    let store = OfflineReaderSnapshotStore(directory: directory)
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

      let initial = snapshot(origin: origin, readerId: "reader_a", isOwner: false, lastVerifiedAtMs: 0)
      try await store.write(sessionHandle: handle, snapshot: initial)

      let reopened = OfflineReaderSnapshotStore(directory: directory)
      let restored = try await reopened.read(sessionHandle: handle)
      XCTAssertEqual(restored, initial)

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

  func testExactPerHandleIsolationAndIdempotentDeletion() async throws {
    let store = OfflineReaderSnapshotStore(directory: directory)
    let first = snapshot(origin: "https://read.example.org", readerId: "reader_a")
    let sameHostOtherPort = snapshot(origin: "https://read.example.org:8443", readerId: "reader_b")
    let otherServer = snapshot(origin: "https://other.example.org", readerId: "reader_c")

    try await store.write(sessionHandle: first.sessionHandle, snapshot: first)
    try await store.write(sessionHandle: sameHostOtherPort.sessionHandle, snapshot: sameHostOtherPort)
    try await store.write(sessionHandle: otherServer.sessionHandle, snapshot: otherServer)

    try await store.clear(sessionHandle: first.sessionHandle)
    try await store.clear(sessionHandle: first.sessionHandle)

    let clearedFirst = try await store.read(sessionHandle: first.sessionHandle)
    XCTAssertNil(clearedFirst)
    XCTAssertFalse(FileManager.default.fileExists(atPath: store.fileURL(for: first.sessionHandle).path))
    let keptPort = try await store.read(sessionHandle: sameHostOtherPort.sessionHandle)
    XCTAssertEqual(keptPort, sameHostOtherPort)
    let keptOther = try await store.read(sessionHandle: otherServer.sessionHandle)
    XCTAssertEqual(keptOther, otherServer)
  }

  func testRejectsInvalidHandlesAndMismatchedOwnershipWithoutTouchingDisk() async throws {
    let store = OfflineReaderSnapshotStore(directory: directory)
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
        try await store.write(sessionHandle: badHandle, snapshot: valid)
        XCTFail("Write accepted invalid handle: \(badHandle)")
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
  }

  func testDetectsCorruptTamperedOversizedAndNonRegularFiles() async throws {
    let store = OfflineReaderSnapshotStore(directory: directory)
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

  func testReportsUnavailableWhenStoragePathCannotBeCreated() async throws {
    let blockingFile = directory.appendingPathComponent("not-a-directory")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try Data("occupied".utf8).write(to: blockingFile)
    let store = OfflineReaderSnapshotStore(
      directory: blockingFile.appendingPathComponent("nested", isDirectory: true)
    )
    let record = snapshot()
    do {
      try await store.write(sessionHandle: record.sessionHandle, snapshot: record)
      XCTFail("Write succeeded under an unwritable parent path")
    } catch OfflineReaderSnapshotStore.StorageError.unavailable {}
  }

  func testBridgeModuleEnforcesEnvelopeAndRejectsExtraCredentialFields() throws {
    let store = OfflineReaderSnapshotStore(directory: directory)
    let module = LyridOfflineReaderStore(store: store)
    let handle = "server:https://read.example.org"

    let noneReply = callBridge { resolve, reject in
      module.readOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(noneReply["version"] as? Int, 1)
    XCTAssertEqual(noneReply["kind"] as? String, "none")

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

    let clearReply = callBridge { resolve, reject in
      module.clearOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(clearReply["kind"] as? String, "ok")

    let afterClear = callBridge { resolve, reject in
      module.readOfflineReader(handle, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(afterClear["kind"] as? String, "none")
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
