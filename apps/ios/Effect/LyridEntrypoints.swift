import Foundation
import React

@objc(LyridEntrypoints)
public final class LyridEntrypoints: RCTEventEmitter {
  private static let eventName = "lyridEntry"
  private static let lock = NSLock()
  private static weak var current: LyridEntrypoints?
  private static var pending: [[String: Any]] = []
  private static var lastShortcut: (type: String, at: Date)?

  private var observing = false

  @objc public override var methodQueue: DispatchQueue { .main }

  @objc public override static func requiresMainQueueSetup() -> Bool { false }

  public override func supportedEvents() -> [String]! { [Self.eventName] }

  public override func startObserving() {
    Self.lock.lock()
    Self.current = self
    observing = true
    let entries = Self.pending
    Self.pending = []
    Self.lock.unlock()
    for entry in entries {
      sendEvent(withName: Self.eventName, body: entry)
    }
  }

  public override func stopObserving() {
    Self.lock.lock()
    observing = false
    Self.lock.unlock()
  }

  public override func invalidate() {
    Self.lock.lock()
    if Self.current === self { Self.current = nil }
    observing = false
    Self.lock.unlock()
    super.invalidate()
  }

  @objc(initial:reject:)
  public func initial(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.lock.lock()
    Self.current = self
    let entries = Self.pending
    Self.pending = []
    Self.lock.unlock()
    resolve(["entries": entries])
  }

  static func acceptShortcut(_ type: String) {
    let now = Date()
    Self.lock.lock()
    if let last = Self.lastShortcut, last.type == type,
      now.timeIntervalSince(last.at) < 1
    {
      Self.lock.unlock()
      return
    }
    Self.lastShortcut = (type, now)
    Self.lock.unlock()
    accept(["kind": "url", "url": type])
  }

  static func acceptDocument() {
    accept(["kind": "document"])
  }

  private static func accept(_ entry: [String: Any]) {
    var target: LyridEntrypoints?
    Self.lock.lock()
    if let current = Self.current, current.observing {
      target = current
    } else {
      Self.pending.append(entry)
    }
    Self.lock.unlock()
    guard let target else { return }
    DispatchQueue.main.async {
      target.sendEvent(withName: Self.eventName, body: entry)
    }
  }
}
