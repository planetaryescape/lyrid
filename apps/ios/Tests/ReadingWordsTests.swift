import XCTest

@testable import Marginalia

final class ReadingWordsTests: XCTestCase {
  private typealias Cell = (day: Int, hour: Int, amount: Double)

  private func grid(_ cells: [Cell]) -> [Double] {
    cells.reduce(into: [Double](repeating: 0, count: 168)) {
      $0[$1.day * 24 + $1.hour] += $1.amount
    }
  }

  private func time(
    _ minutes: Double = 360, days: Int = 19, heat: [Cell] = [], short: [Cell] = [],
    long: [Cell] = []
  ) -> RoomTime {
    let split = RoomTime.Split(short: 0, middle: 0, long: 0)
    return RoomTime(
      activeTimeMs: minutes * 60_000, readingDays: days, heat: grid(heat),
      shortSlots: grid(short), longSlots: grid(long), weekday: split, weekend: split,
      partial: false, readsPartial: false, feeds: [])
  }

  func testSaysThereIsNoReadingYet() {
    XCTAssertEqual(ReadingWords.sentence(time(0.9), .month), "No reading yet this month.")
    XCTAssertEqual(
      ReadingWords.sentence(time(0, days: 0), .thirty), "No reading yet in the last 30 days.")
  }

  func testNamesWhenShortAndLongReadsHappen() {
    let both = time(
      short: [(0, 7, 3), (1, 8, 3), (2, 7, 2), (3, 6, 2)],
      long: [(5, 14, 2), (5, 15, 2), (6, 10, 1)])
    XCTAssertEqual(
      ReadingWords.sentence(both, .month),
      "This month you read for 6 hours over 19 days, mostly short reads before 9 a.m. and long ones on Saturday afternoons."
    )
    let short = time(short: [(0, 20, 1), (1, 20, 1), (2, 21, 1), (3, 19, 1), (4, 20, 1)])
    XCTAssertEqual(
      ReadingWords.sentence(short, .ninety),
      "In the last 90 days you read for 6 hours over 19 days, mostly short reads in the evening.")
    XCTAssertEqual(
      ReadingWords.sentence(time(long: [(5, 14, 4)]), .month),
      "This month you read for 6 hours over 19 days, with long reads mostly on Saturday afternoons."
    )
  }

  func testFallsBackToTheBusiestPartOfTheDayOrToNoPattern() {
    let night = time(heat: [(0, 23, 30), (1, 23, 30), (2, 22, 30), (3, 1, 30)])
    XCTAssertEqual(
      ReadingWords.sentence(night, .month),
      "This month you read for 6 hours over 19 days, mostly late at night.")
    let even = time(
      45, days: 1, heat: [(0, 2, 10), (0, 7, 10), (0, 10, 10), (0, 14, 10), (0, 20, 10)])
    XCTAssertEqual(
      ReadingWords.sentence(even, .month), "This month you read for 45 minutes over 1 day.")
  }

  func testShortAgainstLongGivesSharesOfEveryRead() {
    XCTAssertEqual(
      RoomTime.Split(short: 2, middle: 1, long: 5).summary, "25% short · 63% long · 8 reads")
    XCTAssertEqual(
      RoomTime.Split(short: 1, middle: 0, long: 0).summary, "100% short · 0% long · 1 read")
    XCTAssertEqual(RoomTime.Split(short: 0, middle: 0, long: 0).summary, "No reads")
  }

  func testLovedReadsSayHowLongAgo() {
    let ages = [
      0: "today", 1: "1 day ago", 29: "29 days ago", 30: "1 month ago", 200: "7 months ago",
      365: "1 year ago", 800: "2 years ago",
    ]
    for (days, words) in ages {
      let item = Revisit(articleId: "a", article: .init(title: "T"), daysSinceLastRead: days)
      XCTAssertEqual(item.loved, words)
    }
  }
}
