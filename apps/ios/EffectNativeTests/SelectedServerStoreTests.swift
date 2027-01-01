import Darwin
import Foundation
import LyridEffect
import React
import XCTest

final class SelectedServerStoreTests: XCTestCase {
  private var directory: URL!
  private var fileURL: URL { directory.appendingPathComponent("selection.json") }
  private let origin = "https://read.example.org"

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("lyrid-selected-server-tests-\(UUID().uuidString)", isDirectory: true)
  }

  override func tearDownWithError() throws {
    if let directory { try? FileManager.default.removeItem(at: directory) }
  }

  private func makeStore(
    fileSystem: any SelectedServerFileSystem = SystemSelectedServerFileSystem(),
    available: Bool = true
  ) throws -> SelectedServerStore {
    try SelectedServerStore(
      directory: directory, fileSystem: fileSystem, protectedDataAvailable: { available }
    )
  }

  func testPersistsOnlyOriginAcrossReopenOverwriteAndClear() async throws {
    let store = try makeStore()
    let missing = try await store.read()
    XCTAssertNil(missing)
    try await store.clear()
    try await store.write(serverOrigin: origin)

    let reopened = try makeStore()
    let restored = try await reopened.read()
    XCTAssertEqual(restored, origin)
    let fields = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: fileURL)) as? NSDictionary
    )
    XCTAssertEqual(fields, ["version": 1, "serverOrigin": origin])

    let replacement = "https://other.example.org:8443"
    try await reopened.write(serverOrigin: replacement)
    let updated = try await store.read()
    XCTAssertEqual(updated, replacement)
    XCTAssertEqual(
      try FileManager.default.contentsOfDirectory(atPath: directory.path), ["selection.json"])
    try await reopened.clear()
    let cleared = try await makeStore().read()
    XCTAssertNil(cleared)
  }

  func testProtectsDirectoryAndReplacedFileAndExcludesBothFromBackup() async throws {
    let store = try makeStore()
    for selected in [origin, "https://other.example.org"] {
      try await store.write(serverOrigin: selected)
      for url in [directory!, fileURL] {
        XCTAssertEqual(
          try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true
        )
        #if !targetEnvironment(simulator)
          let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
          XCTAssertEqual(attributes[.protectionKey] as? FileProtectionType, .complete)
        #endif
      }
    }
  }

  func testAcceptsCanonicalHTTPSDiscoveryOrigins() async throws {
    let store = try makeStore()
    for (index, selected) in [
      origin, "https://read.example.org:8443", "https://localhost",
      "https://read.example.org:1", "https://read.example.org:65535",
      "https://127.0.0.1:9443", "https://[::1]:9443", "https://[fd00::1]",
      "https://[2001:db8::1:0:0:1]",
      "https://[::ffff:7f00:1]", "https://xn--bcher-kva.example", "https://my_reader.example",
    ].enumerated() {
      let context = "canonical vector \(index + 1)"
      do {
        try await store.write(serverOrigin: selected)
      } catch {
        XCTFail("\(context) write threw \(error.rawValue)")
      }
      do {
        let restored = try await store.read()
        XCTAssertEqual(restored, selected, "\(context) read mismatch")
      } catch {
        XCTFail("\(context) read threw \(error.rawValue)")
      }
      do {
        let entries = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        XCTAssertEqual(
          entries, ["selection.json"],
          "\(context) directory mismatch")
      } catch {
        let failure = error as NSError
        XCTFail("\(context) directory threw \(failure.domain) code \(failure.code)")
      }
    }
  }

  func testDomainPunctuationMatchesPersistedContract() async throws {
    let store = try makeStore()
    let sharedPunctuation = "!$&'()+,-.;=_~"
    for character in "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~" {
      let candidate = "https://a\(character)b.example"
      if sharedPunctuation.contains(character) {
        try await store.write(serverOrigin: candidate)
        let restored = try await store.read()
        XCTAssertEqual(restored, candidate)
      } else {
        do {
          try await store.write(serverOrigin: candidate)
          XCTFail("Expected invalidOrigin")
        } catch {
          XCTAssertEqual(error as? SelectedServerStorageError, .invalidOrigin)
        }
      }
    }
  }

  func testRejectsNoncanonicalOrNonServerOriginsWithoutReplacingSelection() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    for invalid in [
      "", "read.example.org", "http://localhost", "http://read.example.org",
      "HTTPS://read.example.org", "https://READ.example.org", origin + "/",
      origin + "/api/auth", origin + "?token=fixture", origin + "#fragment",
      "https://user:fixture@read.example.org", "https://read.example.org:",
      origin + ":443", origin + ":0444", origin + ":0", origin + ":65536",
      " https://read.example.org", origin + "\n", "https://read.example.org\\path",
      "https://read%2eexample.org", "https://.example.org", "https://example.org.",
      "https://read..example.org", "https://*.example.org",
      "https://fixture.convex.cloud", "https://fixture.convex.site",
      "https://bücher.example", "https://127.1", "https://2130706433",
      "https://0x7f000001", "https://0177.0.0.1", "https://example.123",
      "https://[0:0:0:0:0:0:0:1]", "https://[::ffff:127.0.0.1]",
      "https://[FD00::1]", "https://" + String(repeating: "x", count: 2_049),
    ] {
      do {
        try await store.write(serverOrigin: invalid)
        XCTFail("Expected invalidOrigin")
      } catch {
        XCTAssertEqual(error as? SelectedServerStorageError, .invalidOrigin)
      }
    }
    let retained = try await store.read()
    XCTAssertEqual(retained, origin)
  }

  func testCorruptAndOversizedRecordsAreNotMissingOrSilentlyRepaired() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let records = [
      Data(), Data("not-json".utf8),
      Data(#"{"version":2,"serverOrigin":"https://read.example.org"}"#.utf8),
      Data(#"{"version":true,"serverOrigin":"https://read.example.org"}"#.utf8),
      Data(#"{"version":1.5,"serverOrigin":"https://read.example.org"}"#.utf8),
      Data(#"{"version":1,"serverOrigin":"https://READ.example.org"}"#.utf8),
      Data(#"{"version":1,"serverOrigin":"http://localhost"}"#.utf8),
      Data(#"{"version":1,"serverOrigin":"https://read.example.org","isOwner":true}"#.utf8),
      Data(#"{"version":1,"serverOrigin":null}"#.utf8),
      Data(repeating: 0x20, count: SelectedServerStore.maxRecordBytes + 1),
    ]
    for data in records {
      try data.write(to: fileURL)
      do {
        _ = try await store.read()
        XCTFail("Expected corrupt")
      } catch {
        XCTAssertEqual(error as? SelectedServerStorageError, .corrupt)
      }
      XCTAssertEqual(try Data(contentsOf: fileURL), data)
    }
    try await store.clear()
    try FileManager.default.createDirectory(at: fileURL, withIntermediateDirectories: false)
    do {
      _ = try await store.read()
      XCTFail("Expected corrupt for a directory")
    } catch {
      XCTAssertEqual(error as? SelectedServerStorageError, .corrupt)
    }
  }

  func testDoesNotFollowSymbolicLinks() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let target = directory.appendingPathComponent("unrelated.json")
    try FileManager.default.moveItem(at: fileURL, to: target)
    try FileManager.default.createSymbolicLink(at: fileURL, withDestinationURL: target)
    do {
      _ = try await store.read()
      XCTFail("Expected corrupt for a symbolic link")
    } catch {
      XCTAssertEqual(error as? SelectedServerStorageError, .corrupt)
    }
    try await store.clear()
    XCTAssertTrue(FileManager.default.fileExists(atPath: target.path))
  }

  func testLockedReadWriteAndClearPreserveSelection() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let locked = try makeStore(available: false)
    for operation in [
      { _ = try await locked.read() },
      { try await locked.write(serverOrigin: "https://other.example.org") },
      { try await locked.clear() },
    ] {
      do {
        try await operation()
        XCTFail("Expected locked")
      } catch {
        XCTAssertEqual(error as? SelectedServerStorageError, .locked)
      }
    }
    let retained = try await store.read()
    XCTAssertEqual(retained, origin)
  }

  func testUnavailableOperationsPreserveSelection() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let failed = try makeStore(fileSystem: UnavailableFileSystem())
    for operation in [
      { _ = try await failed.read() },
      { try await failed.write(serverOrigin: "https://other.example.org") },
      { try await failed.clear() },
    ] {
      do {
        try await operation()
        XCTFail("Expected unavailable")
      } catch {
        XCTAssertEqual(error as? SelectedServerStorageError, .unavailable)
      }
    }
    let retained = try await makeStore().read()
    XCTAssertEqual(retained, origin)
  }

  func testFailedFileWritePreservesCommittedSelection() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let committed = try Data(contentsOf: fileURL)
    try FileManager.default.setAttributes(
      [.posixPermissions: 0o500], ofItemAtPath: directory.path)
    defer {
      try? FileManager.default.setAttributes(
        [.posixPermissions: 0o700], ofItemAtPath: directory.path)
    }
    do {
      try await store.write(serverOrigin: "https://other.example.org")
      XCTFail("Expected unavailable for a nonwritable directory")
    } catch {
      XCTAssertEqual(error as? SelectedServerStorageError, .unavailable)
    }
    XCTAssertEqual(try Data(contentsOf: fileURL), committed)
    XCTAssertEqual(
      try FileManager.default.contentsOfDirectory(atPath: directory.path), ["selection.json"])
    let retained = try await makeStore().read()
    XCTAssertEqual(retained, origin)
  }

  func testFailedRenameRemovesStageAndPreservesDestination() async throws {
    let store = try makeStore()
    try FileManager.default.createDirectory(at: fileURL, withIntermediateDirectories: true)
    let existing = fileURL.appendingPathComponent("existing.json")
    let committed = Data(#"{"version":1,"serverOrigin":"https://read.example.org"}"#.utf8)
    try committed.write(to: existing)

    do {
      try await store.write(serverOrigin: "https://other.example.org")
      XCTFail("Expected unavailable when a directory blocks replacement")
    } catch {
      XCTAssertEqual(error as? SelectedServerStorageError, .unavailable)
    }

    XCTAssertEqual(try Data(contentsOf: existing), committed)
    XCTAssertEqual(
      try FileManager.default.contentsOfDirectory(atPath: directory.path), ["selection.json"])
    XCTAssertEqual(
      try FileManager.default.contentsOfDirectory(atPath: fileURL.path), ["existing.json"])
  }

  func testStageCollisionPreservesForeignFileAndCommittedSelection() async throws {
    let store = try makeStore()
    try await store.write(serverOrigin: origin)
    let committed = try Data(contentsOf: fileURL)
    let identifier = try XCTUnwrap(UUID(uuidString: "13000000-0000-4000-8000-000000000001"))
    let staged = directory.appendingPathComponent(identifier.uuidString)
    let foreign = Data("foreign staged bytes".utf8)
    try foreign.write(to: staged)
    let fileSystem = SystemSelectedServerFileSystem(stagingID: { identifier })

    do {
      try fileSystem.write(Data("replacement bytes".utf8), to: fileURL)
      XCTFail("Expected an exclusive creation collision")
    } catch {
      let failure = error as NSError
      XCTAssertEqual(failure.domain, NSPOSIXErrorDomain)
      XCTAssertEqual(failure.code, Int(EEXIST))
    }

    XCTAssertEqual(try Data(contentsOf: staged), foreign)
    XCTAssertEqual(try Data(contentsOf: fileURL), committed)
    XCTAssertEqual(
      Set(try FileManager.default.contentsOfDirectory(atPath: directory.path)),
      ["selection.json", identifier.uuidString])
  }

  func testBridgeRegistrationAndSafeVersionedReplies() async throws {
    XCTAssertFalse(LyridSelectedServerStore.requiresMainQueueSetup())
    XCTAssertEqual(LyridSelectedServerStore.moduleName(), "LyridSelectedServerStore")
    XCTAssertTrue(
      (RCTGetModuleClasses() ?? []).contains { $0 === LyridSelectedServerStore.self }
    )
    let bridge = LyridSelectedServerStore(store: try makeStore())
    let missing = await reply { resolve in
      bridge.readSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(missing, ["version": 1, "kind": "none"])
    let invalid = await reply { resolve in
      bridge.writeSelectedServer(
        "https://user:fixture@read.example.org", resolve: resolve, reject: reject)
    }
    XCTAssertEqual(invalid, ["version": 1, "kind": "error", "code": "invalidOrigin"])
    let written = await reply { resolve in
      bridge.writeSelectedServer(origin, resolve: resolve, reject: reject)
    }
    XCTAssertEqual(written, ["version": 1, "kind": "ok"])
    let selected = await reply { resolve in
      bridge.readSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(selected, ["version": 1, "kind": "selected", "serverOrigin": origin])
    let cleared = await reply { resolve in
      bridge.clearSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(cleared, ["version": 1, "kind": "ok"])
    let locked = LyridSelectedServerStore(store: try makeStore(available: false))
    let lockedReply = await reply { resolve in
      locked.readSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(lockedReply, ["version": 1, "kind": "error", "code": "locked"])
    let unavailable = LyridSelectedServerStore(
      store: try makeStore(fileSystem: UnavailableFileSystem()))
    let failure = await reply { resolve in
      unavailable.readSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(failure, ["version": 1, "kind": "error", "code": "unavailable"])
    try Data("invalid".utf8).write(to: fileURL)
    let corrupt = await reply { resolve in
      bridge.readSelectedServer(resolve, reject: reject)
    }
    XCTAssertEqual(corrupt, ["version": 1, "kind": "error", "code": "corrupt"])
  }

  private func reply(
    _ operation: (@escaping RCTPromiseResolveBlock) -> Void
  ) async -> NSDictionary? {
    let completed = expectation(description: "bridge reply")
    var result: NSDictionary?
    operation {
      result = $0 as? NSDictionary
      completed.fulfill()
    }
    await fulfillment(of: [completed], timeout: 5)
    return result
  }

  private var reject: RCTPromiseRejectBlock {
    { _, _, _ in XCTFail("Expected a sanitized result, not promise rejection") }
  }
}

private struct UnavailableFileSystem: SelectedServerFileSystem {
  func read(at url: URL, limit: Int) throws -> Data? {
    throw NSError(
      domain: "fixture", code: 1,
      userInfo: [
        NSLocalizedDescriptionKey: "Sensitive details must not cross the bridge"
      ])
  }

  func write(_ data: Data, to url: URL) throws {
    throw CocoaError(.fileWriteNoPermission)
  }

  func clear(at url: URL) throws {
    throw CocoaError(.fileWriteNoPermission)
  }
}
