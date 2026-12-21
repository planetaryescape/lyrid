import XCTest

@testable import Marginalia

final class LyridSkyTests: XCTestCase {
  private var calendar: Calendar {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(secondsFromGMT: 0)!
    return cal
  }

  private func date(_ year: Int, _ month: Int, _ day: Int) -> Date {
    calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 12))!
  }

  func testAprilPeakAndActiveWindow() {
    let peak = LyridShower.status(on: date(2026, 4, 21), calendar: calendar)
    XCTAssertTrue(peak.active)
    XCTAssertTrue(peak.peak)
    XCTAssertEqual(peak.badge, "Lyrid peak")
    XCTAssertEqual(peak.daysUntilPeak, 0)

    let active = LyridShower.status(on: date(2026, 4, 18), calendar: calendar)
    XCTAssertTrue(active.active)
    XCTAssertFalse(active.peak)
    XCTAssertEqual(active.badge, "Lyrids active")
    XCTAssertEqual(active.daysUntilPeak, 3)
  }

  func testCountdownAcrossYearBoundary() {
    let winter = LyridShower.status(on: date(2026, 12, 21), calendar: calendar)
    XCTAssertFalse(winter.active)
    XCTAssertNil(winter.badge)
    XCTAssertEqual(winter.daysUntilPeak, 122)
    XCTAssertEqual(winter.sentence, "122 days until the next April peak.")
  }
}
