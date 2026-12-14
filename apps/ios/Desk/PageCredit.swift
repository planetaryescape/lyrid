import Foundation

struct PageSource: Codable, Equatable {
  let sourceId: String
  let paragraphWords: [Int]
  var nativeIndices: [Int]?
  var nativeWords: [Int]?
  var coverage: String
  let timeZone: String
  let goalWords: Int?
  let pendingGoalDay: String?
  let pendingGoalWords: Int?
}

struct PageCredit: Codable, Equatable {
  let sourceId: String
  var coverage: String
  var visualTimeMs: Int
  let timeZone: String
  let goalWords: Int?

  var fields: [String: Any] {
    [
      "sourceId": sourceId, "coverage": coverage, "visualTimeMs": visualTimeMs,
      "timeZone": timeZone, "goalWords": goalWords.map { $0 as Any } ?? NSNull(),
    ]
  }
}

struct PageClock {
  private var allowance = [Int: Int]()
  private var exposure = [Int: Int]()
  private var visit: UUID?

  mutating func count(
    _ ms: Int, visible: [Int: Range<Int>], source: inout PageSource, sample: inout ReadingTime
  ) {
    if visit != sample.id {
      visit = sample.id
      allowance.removeAll()
      exposure.removeAll()
    }
    guard ms > 0, !visible.isEmpty else {
      exposure.removeAll()
      return
    }
    let day = sample.day(in: source.timeZone)
    let goal =
      source.pendingGoalDay.map { day >= $0 } == true ? source.pendingGoalWords : source.goalWords
    var credit =
      sample.pageCredit
      ?? PageCredit(
        sourceId: source.sourceId, coverage: String(repeating: "0", count: source.coverage.count),
        visualTimeMs: 0, timeZone: source.timeZone, goalWords: goal)
    guard credit.sourceId == source.sourceId else { return }
    var covered = source.coverage.compactMap { $0.hexDigitValue }
    var earned = credit.coverage.compactMap { $0.hexDigitValue }
    guard covered.count == earned.count else { return }
    credit.visualTimeMs += ms
    var budget = ms * 220
    var offset = 0
    var next = [Int: Int]()
    for (i, words) in source.paragraphWords.enumerated() {
      let cells = (words + 7) / 8
      defer { offset += cells }
      let native = source.nativeIndices.flatMap { $0.indices.contains(i) ? $0[i] : nil } ?? i
      guard let range = visible[native] else { continue }
      for index in range.clamped(to: 0..<cells) {
        let cell = offset + index
        let n = cell / 4
        let bit = 1 << (cell % 4)
        guard covered.indices.contains(n), covered[n] & bit == 0 else { continue }
        next[cell] = (exposure[cell] ?? 0) + ms
        guard next[cell, default: 0] >= 1000, budget > 0 else { continue }
        let cost = min(8, words - index * 8) * 60000
        let used = min(budget, cost - allowance[cell, default: 0])
        budget -= used
        allowance[cell, default: 0] += used
        if allowance[cell] == cost {
          covered[n] |= bit
          earned[n] |= bit
          allowance[cell] = nil
        }
      }
    }
    exposure = next
    source.coverage = covered.map { String($0, radix: 16) }.joined()
    credit.coverage = earned.map { String($0, radix: 16) }.joined()
    sample.pageCredit = credit
  }

  static func visible(words: Int, rect: CGRect, height: CGFloat) -> Range<Int> {
    guard words > 0, rect.height > 0, height > 0 else { return 0..<0 }
    let from = min(1, max(0, -rect.minY / rect.height))
    let to = min(1, max(0, (height - rect.minY) / rect.height))
    let first = Int(ceil(from * CGFloat(words) / 8))
    let last = to == 1 ? (words + 7) / 8 : Int(floor(to * CGFloat(words) / 8))
    return first..<max(first, last)
  }
}
