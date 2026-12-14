import Foundation

enum ReadingWords {
  private static let weekdays = [
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  ]
  private static let parts = [
    (when: "late at night", noun: "nights"), (when: "before 9 a.m.", noun: "early mornings"),
    (when: "in the morning", noun: "mornings"), (when: "in the afternoon", noun: "afternoons"),
    (when: "in the evening", noun: "evenings"),
  ]
  private static let share = 0.4
  private static let reads = 3.0

  static func duration(_ milliseconds: Double) -> String {
    let minutes = Int((milliseconds / 60_000).rounded())
    guard minutes >= 60 else { return count(minutes, "minute") }
    let hours = minutes / 60
    if hours >= 10 { return count(Int((Double(minutes) / 60).rounded()), "hour") }
    switch minutes % 60 {
    case 45...: return count(hours + 1, "hour")
    case 15...: return "\(count(hours, "hour")) 30 minutes"
    default: return count(hours, "hour")
    }
  }

  static func sentence(_ time: RoomTime, _ period: RoomPeriod) -> String {
    guard time.activeTimeMs >= 60_000, time.readingDays > 0 else {
      return period == .month
        ? "No reading yet this month." : "No reading yet in the last \(period.days) days."
    }
    let start = period == .month ? "This month" : "In the last \(period.days) days"
    let base =
      "\(start) you read for \(duration(time.activeTimeMs)) over \(count(time.readingDays, "day"))"
    let short = most(time.shortSlots, atLeast: reads)
    let long = most(time.longSlots, atLeast: reads)
    switch (short, long) {
    case (let short?, let long?):
      return "\(base), mostly short reads \(short) and long ones \(long)."
    case (let short?, nil): return "\(base), mostly short reads \(short)."
    case (nil, let long?): return "\(base), with long reads mostly \(long)."
    default: return base + (most(time.heat, atLeast: 1).map { ", mostly \($0)." } ?? ".")
    }
  }

  private static func count(_ number: Int, _ word: String) -> String {
    "\(number) \(word)\(number == 1 ? "" : "s")"
  }

  private static func part(_ hour: Int) -> Int {
    switch hour {
    case 5..<9: 1
    case 9..<12: 2
    case 12..<18: 3
    case 18..<22: 4
    default: 0
    }
  }

  private static func most(_ slots: [Double], atLeast least: Double) -> String? {
    let total = slots.reduce(0, +)
    guard total >= least, total > 0 else { return nil }
    var cells = [Double](repeating: 0, count: weekdays.count * parts.count)
    var spread = [Double](repeating: 0, count: parts.count)
    for (slot, value) in slots.enumerated() where slot < 168 {
      cells[slot / 24 * parts.count + part(slot % 24)] += value
      spread[part(slot % 24)] += value
    }
    let cell = top(cells)
    if cells[cell] / total >= share {
      return "on \(weekdays[cell / parts.count]) \(parts[cell % parts.count].noun)"
    }
    let best = top(spread)
    return spread[best] / total >= share ? parts[best].when : nil
  }

  private static func top(_ values: [Double]) -> Int {
    values.indices.reduce(0) { values[$1] > values[$0] ? $1 : $0 }
  }
}

extension Int {
  func of(_ noun: String) -> String { "\(self) \(noun)\(self == 1 ? "" : "s")" }
}
