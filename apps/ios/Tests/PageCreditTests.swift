import XCTest

@testable import Marginalia

final class PageCreditTests: XCTestCase {
  func testTitleAndLooseTextDoNotShiftPageCredit() {
    var clock = PageClock()
    var source = PageSource(
      sourceId: "page", paragraphWords: [1, 3, 1], nativeIndices: [-1, 1, 2],
      nativeWords: [0, 3, 1], coverage: "0", timeZone: "UTC", goalWords: nil, pendingGoalDay: nil,
      pendingGoalWords: nil)
    var sample = ReadingTime(id: UUID(), start: Date(), end: Date())
    clock.count(2000, visible: [0: 0..<1, 1: 0..<1], source: &source, sample: &sample)
    XCTAssertEqual(sample.pageCredit?.coverage, "2")
  }

  func testOnlyFullyVisibleCellsOfLongParagraphsCount() {
    XCTAssertEqual(
      PageClock.visible(
        words: 32, rect: CGRect(x: 0, y: -100, width: 200, height: 400), height: 200), 1..<3)
    XCTAssertEqual(
      PageClock.visible(words: 9, rect: CGRect(x: 0, y: 0, width: 200, height: 100), height: 100),
      0..<2)
  }
  func testEachVisitSendsOnlyNewCreditWithinTimeBudget() throws {
    var clock = PageClock()
    var source = PageSource(
      sourceId: "page", paragraphWords: [8, 9], coverage: "1", timeZone: "UTC", goalWords: 300,
      pendingGoalDay: "2000-01-01", pendingGoalWords: 600)
    var sample = ReadingTime(id: UUID(), start: Date(), end: Date())
    let view = [0: 0..<1, 1: 0..<2]
    clock.count(2000, visible: view, source: &source, sample: &sample)
    XCTAssertEqual(sample.pageCredit?.coverage, "0")
    clock.count(1000, visible: view, source: &source, sample: &sample)
    XCTAssertEqual(sample.pageCredit?.coverage, "6")
    XCTAssertEqual(sample.pageCredit?.goalWords, 600)
    XCTAssertEqual(source.coverage, "7")
    sample = ReadingTime(id: UUID(), start: Date(), end: Date())
    clock.count(0, visible: view, source: &source, sample: &sample)
    XCTAssertNil(sample.pageCredit)
    clock.count(5000, visible: view, source: &source, sample: &sample)
    XCTAssertEqual(sample.pageCredit?.coverage, "0")
    XCTAssertEqual(
      try JSONDecoder().decode(ReadingTime.self, from: JSONEncoder().encode(sample)), sample)
  }
}
