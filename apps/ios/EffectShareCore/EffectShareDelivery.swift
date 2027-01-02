import Foundation

public struct EffectShareDelivery: Sendable {
  public let outbox: EffectShareOutbox
  private let client: EffectShareClient

  public init(
    outbox: EffectShareOutbox = .shared, client: EffectShareClient = EffectShareClient()
  ) {
    self.outbox = outbox
    self.client = client
  }

  public func attempt(
    _ item: ShareOutboxItem, snapshot: ShareAccountSnapshot
  ) async -> ShareDeliveryReport {
    guard outbox.claim(item.id) else {
      return ShareDeliveryReport(itemId: item.id, kind: item.kind, outcome: .queued)
    }
    let fileURL = try? outbox.materializeFile(for: item)
    defer { outbox.discardMaterializedFile(at: fileURL) }
    let report = await client.deliver(
      item: item, snapshot: snapshot, fileURL: fileURL)
    switch report.outcome {
    case .saved, .importing, .rejected:
      outbox.remove(item.id)
    case .queued:
      outbox.release(item.id, problem: report.message)
    }
    return report
  }

  public func remove(_ item: ShareOutboxItem) {
    outbox.remove(item.id)
  }

  public func releaseQueued(_ item: ShareOutboxItem, problem: String? = nil) {
    outbox.release(item.id, problem: problem)
  }

  public func drainQueued(limit: Int = 20) async -> [ShareDeliveryReport] {
    guard let snapshot = EffectShareAccount.current() else { return [] }
    var reports: [ShareDeliveryReport] = []
    for item in outbox.items().prefix(limit) where item.accountKey == snapshot.accountKey {
      reports.append(await attempt(item, snapshot: snapshot))
    }
    return reports
  }
}
