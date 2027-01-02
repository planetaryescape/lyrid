import Foundation
import React

@objc(LyridShareInbox)
public final class LyridShareInbox: NSObject, RCTBridgeModule {
  private let delivery = EffectShareDelivery()

  public static func moduleName() -> String! { "LyridShareInbox" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  public var methodQueue: DispatchQueue {
    DispatchQueue(label: "xyz.planetaryescape.lyrid.effectui.share-inbox")
  }

  @objc(getAccount:reject:)
  public func getAccount(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let snapshot = EffectShareAccount.current(), let account = snapshot.jsonObject else {
      resolve(["version": 1, "kind": "none"])
      return
    }
    resolve(["version": 1, "kind": "account", "account": account])
  }

  @objc(setAccount:resolve:reject:)
  public func setAccount(
    _ raw: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      guard JSONSerialization.isValidJSONObject(raw) else {
        reject("invalid_account", "Share account is invalid", nil)
        return
      }
      let data = try JSONSerialization.data(withJSONObject: raw)
      let snapshot = try JSONDecoder().decode(ShareAccountSnapshot.self, from: data)
      try EffectShareAccount.save(snapshot)
      resolve(["version": 1, "kind": "ok"])
    } catch {
      reject("unavailable", "Share account could not be saved", error)
    }
  }

  @objc(clearAccount:authUserId:readerId:resolve:reject:)
  public func clearAccount(
    _ serverOrigin: String, authUserId: String, readerId: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    EffectShareAccount.clear(
      serverOrigin: serverOrigin, authUserId: authUserId, readerId: readerId)
    resolve(["version": 1, "kind": "ok"])
  }

  @objc(drain:reject:)
  public func drain(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let delivery = delivery
    Task {
      let reports = await delivery.drainQueued()
      let pending = delivery.outbox.count()
      resolve([
        "version": 1,
        "reports": reports.map(\.dictionary),
        "pending": pending,
      ])
    }
  }
}
