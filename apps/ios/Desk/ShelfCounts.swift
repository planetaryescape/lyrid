import Foundation
import Observation

@MainActor @Observable final class ShelfCounts {
  private struct Waiting: Decodable { let waiting: Double? }
  private struct Kept: Decodable {
    let saved: Double?
    let loved: Double?
  }

  private(set) var numbers = [AccountShelf: Int]()
  @ObservationIgnored private var owner: String?

  func label(_ shelf: AccountShelf) -> String {
    shelf.rawValue + (numbers[shelf].map { " · \($0)" } ?? "")
  }

  func load(_ account: AccountReader) async {
    if owner != account.owner {
      owner = account.owner
      numbers = [:]
    }
    guard let owner else { return }
    async let waiting: Waiting? = try? account.query("home:counts")
    async let kept: Kept? = try? account.query("articleMetadata:counts")
    async let finished: Double? = try? account.query("impressions:recentCount")
    async let passages: Double? = try? account.query("scriptureKeeps:count")
    let (queue, shelves, rated, verses) = await (waiting, kept, finished, passages)
    guard account.owner == owner, !Task.isCancelled else { return }
    var next = numbers
    if let queue { next[.upNext] = queue.waiting.map { Int($0) } }
    if let shelves { next[.loved] = shelves.loved.map { Int($0) } }
    if let shelves, let verses { next[.saved] = shelves.saved.map { Int($0 + verses) } }
    if let rated { next[.finished] = Int(rated) }
    numbers = next
  }
}
