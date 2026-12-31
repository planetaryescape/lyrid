import Foundation
import React

@objc(LyridDiscoveryTransport)
public final class LyridDiscoveryTransport: RCTEventEmitter {
  private let queue = DispatchQueue(
    label: "xyz.planetaryescape.lyrid.effectui.discovery-transport"
  )
  private lazy var engine = DiscoveryTransportEngine(queue: queue) { [weak self] event in
    guard let self, self.isObserving else { return }
    self.sendEvent(withName: DiscoveryTransportEngine.eventName, body: event)
  }
  private var isObserving = false

  @objc public override var methodQueue: DispatchQueue {
    queue
  }

  @objc public override static func requiresMainQueueSetup() -> Bool {
    false
  }

  public override func supportedEvents() -> [String]! {
    [DiscoveryTransportEngine.eventName]
  }

  public override func startObserving() {
    isObserving = true
  }

  public override func stopObserving() {
    isObserving = false
  }

  @objc(startRequest:url:maxBytes:)
  public func startRequest(_ requestId: String, url: String, maxBytes: NSNumber) {
    engine.startRequest(requestId: requestId, urlString: url, maxBytes: maxBytes.intValue)
  }

  @objc(cancelRequest:)
  public func cancelRequest(_ requestId: String) {
    engine.cancelRequest(requestId: requestId)
  }

  public override func invalidate() {
    isObserving = false
    engine.invalidate()
    super.invalidate()
  }
}
