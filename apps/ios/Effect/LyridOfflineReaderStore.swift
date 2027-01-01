import Foundation
import React

@objc(LyridOfflineReaderStore)
public final class LyridOfflineReaderStore: NSObject, RCTBridgeModule {
  public static let protocolVersion = 1
  public static let stateProtocolVersion = 2
  private let store: OfflineReaderSnapshotStore?

  public override init() {
    self.store = try? OfflineReaderSnapshotStore()
    super.init()
  }

  public init(store: OfflineReaderSnapshotStore) {
    self.store = store
    super.init()
  }

  public static func moduleName() -> String! { "LyridOfflineReaderStore" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(readOfflineReader:resolve:reject:)
  public func readOfflineReader(
    _ sessionHandle: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(version: Self.protocolVersion, resolve: resolve) { store in
      if let snapshot = try await store.read(sessionHandle: sessionHandle) {
        return Self.snapshotReply(snapshot, version: Self.protocolVersion)
      }
      return ["version": Self.protocolVersion, "kind": "none"]
    }
  }

  @objc(readOfflineReaderState:resolve:reject:)
  public func readOfflineReaderState(
    _ sessionHandle: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(version: Self.stateProtocolVersion, resolve: resolve) { store in
      switch try await store.readState(sessionHandle: sessionHandle) {
      case .snapshot(let snapshot):
        return Self.snapshotReply(snapshot, version: Self.stateProtocolVersion)
      case .none:
        return ["version": Self.stateProtocolVersion, "kind": "none"]
      case .invalidated:
        return ["version": Self.stateProtocolVersion, "kind": "invalidated"]
      }
    }
  }

  @objc(writeOfflineReader:snapshot:resolve:reject:)
  public func writeOfflineReader(
    _ sessionHandle: String,
    snapshot: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard store != nil else {
      resolve(Self.errorReply("unavailable", version: Self.protocolVersion))
      return
    }
    let parsed: OfflineReaderSnapshotRecord
    do {
      parsed = try OfflineReaderSnapshotStore.parseSnapshotObject(
        snapshot,
        expectedSessionHandle: sessionHandle
      )
    } catch {
      resolve(Self.errorReply(error, version: Self.protocolVersion))
      return
    }
    run(version: Self.protocolVersion, resolve: resolve) { store in
      try await store.write(sessionHandle: sessionHandle, snapshot: parsed)
      return ["version": Self.protocolVersion, "kind": "ok"]
    }
  }

  @objc(clearOfflineReader:resolve:reject:)
  public func clearOfflineReader(
    _ sessionHandle: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(version: Self.protocolVersion, resolve: resolve) { store in
      try await store.clear(sessionHandle: sessionHandle)
      return ["version": Self.protocolVersion, "kind": "ok"]
    }
  }

  @objc(invalidateOfflineReader:resolve:reject:)
  public func invalidateOfflineReader(
    _ sessionHandle: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(version: Self.stateProtocolVersion, resolve: resolve) { store in
      try await store.invalidate(sessionHandle: sessionHandle)
      return ["version": Self.stateProtocolVersion, "kind": "ok"]
    }
  }

  private func run(
    version: Int,
    resolve: @escaping RCTPromiseResolveBlock,
    operation: @escaping (OfflineReaderSnapshotStore) async throws -> [String: Any]
  ) {
    guard let store else {
      resolve(Self.errorReply("unavailable", version: version))
      return
    }
    Task {
      do {
        resolve(try await operation(store))
      } catch {
        resolve(Self.errorReply(error, version: version))
      }
    }
  }

  private static func snapshotReply(
    _ snapshot: OfflineReaderSnapshotRecord,
    version: Int
  ) -> [String: Any] {
    [
      "version": version,
      "kind": "snapshot",
      "snapshot": [
        "serverOrigin": snapshot.serverOrigin,
        "sessionHandle": snapshot.sessionHandle,
        "readerId": snapshot.readerId,
        "isOwner": snapshot.isOwner,
        "lastVerifiedAtMs": NSNumber(value: snapshot.lastVerifiedAtMs),
      ],
    ]
  }

  private static func errorReply(_ error: Error, version: Int) -> [String: Any] {
    switch error as? OfflineReaderSnapshotStore.StorageError {
    case .corrupt, .invalidOwnership:
      return errorReply("corrupt", version: version)
    case .unavailable, .none:
      return errorReply("unavailable", version: version)
    }
  }

  private static func errorReply(_ code: String, version: Int) -> [String: Any] {
    ["version": version, "kind": "error", "code": code]
  }
}
