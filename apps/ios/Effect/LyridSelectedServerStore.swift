import Foundation
import React

@objc(LyridSelectedServerStore)
public final class LyridSelectedServerStore: NSObject, RCTBridgeModule {
  public static let protocolVersion = 1
  private let store: SelectedServerStore?

  public override init() {
    store = try? SelectedServerStore()
    super.init()
  }

  public init(store: SelectedServerStore) {
    self.store = store
    super.init()
  }

  public static func moduleName() -> String! { "LyridSelectedServerStore" }
  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(readSelectedServer:reject:)
  public func readSelectedServer(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve: resolve) { store in
      if let origin = try await store.read() {
        return [
          "version": Self.protocolVersion, "kind": "selected", "serverOrigin": origin,
        ]
      }
      return ["version": Self.protocolVersion, "kind": "none"]
    }
  }

  @objc(writeSelectedServer:resolve:reject:)
  public func writeSelectedServer(
    _ serverOrigin: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve: resolve) { store in
      try await store.write(serverOrigin: serverOrigin)
      return ["version": Self.protocolVersion, "kind": "ok"]
    }
  }

  @objc(clearSelectedServer:reject:)
  public func clearSelectedServer(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve: resolve) { store in
      try await store.clear()
      return ["version": Self.protocolVersion, "kind": "ok"]
    }
  }

  private func run(
    resolve: @escaping RCTPromiseResolveBlock,
    operation: @escaping (SelectedServerStore) async throws -> [String: Any]
  ) {
    guard let store else {
      resolve(Self.errorReply(.unavailable))
      return
    }
    Task {
      do {
        resolve(try await operation(store))
      } catch {
        resolve(Self.errorReply(error as? SelectedServerStorageError ?? .unavailable))
      }
    }
  }

  private static func errorReply(_ error: SelectedServerStorageError) -> [String: Any] {
    ["version": protocolVersion, "kind": "error", "code": error.rawValue]
  }
}
