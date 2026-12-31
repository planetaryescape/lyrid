import Foundation
import React

@objc(LyridOfflineReaderStore)
public final class LyridOfflineReaderStore: NSObject, RCTBridgeModule {
  public static let protocolVersion = 1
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
    guard let store else {
      resolve(Self.errorReply("unavailable"))
      return
    }
    Task {
      do {
        if let snapshot = try await store.read(sessionHandle: sessionHandle) {
          resolve([
            "version": Self.protocolVersion,
            "kind": "snapshot",
            "snapshot": [
              "serverOrigin": snapshot.serverOrigin,
              "sessionHandle": snapshot.sessionHandle,
              "readerId": snapshot.readerId,
              "isOwner": snapshot.isOwner,
              "lastVerifiedAtMs": NSNumber(value: snapshot.lastVerifiedAtMs),
            ],
          ])
        } else {
          resolve(["version": Self.protocolVersion, "kind": "none"])
        }
      } catch {
        resolve(Self.errorReply(error))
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
    guard let store else {
      resolve(Self.errorReply("unavailable"))
      return
    }
    let parsed: OfflineReaderSnapshotRecord
    do {
      parsed = try OfflineReaderSnapshotStore.parseSnapshotObject(
        snapshot,
        expectedSessionHandle: sessionHandle
      )
    } catch {
      resolve(Self.errorReply(error))
      return
    }
    Task {
      do {
        try await store.write(sessionHandle: sessionHandle, snapshot: parsed)
        resolve(["version": Self.protocolVersion, "kind": "ok"])
      } catch {
        resolve(Self.errorReply(error))
      }
    }
  }

  @objc(clearOfflineReader:resolve:reject:)
  public func clearOfflineReader(
    _ sessionHandle: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let store else {
      resolve(Self.errorReply("unavailable"))
      return
    }
    Task {
      do {
        try await store.clear(sessionHandle: sessionHandle)
        resolve(["version": Self.protocolVersion, "kind": "ok"])
      } catch {
        resolve(Self.errorReply(error))
      }
    }
  }

  private static func errorReply(_ error: Error) -> [String: Any] {
    switch error as? OfflineReaderSnapshotStore.StorageError {
    case .corrupt, .invalidOwnership:
      return errorReply("corrupt")
    case .unavailable, .none:
      return errorReply("unavailable")
    }
  }

  private static func errorReply(_ code: String) -> [String: Any] {
    ["version": protocolVersion, "kind": "error", "code": code]
  }
}
