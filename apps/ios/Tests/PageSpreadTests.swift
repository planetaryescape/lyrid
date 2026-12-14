import XCTest

@testable import Marginalia

final class PageSpreadTests: XCTestCase {
  private func spread(_ width: Double, _ choice: Double = 660, beside: Bool = true) -> PageSpread {
    PageSpread(width: width, choice: choice, beside: beside, regular: true)
  }

  func testNotesSitBesideTheTextOnlyWhereTheyFit() {
    XCTAssertFalse(PageSpread(width: 1200, choice: 660, beside: true, regular: false).wide)
    XCTAssertFalse(spread(744).wide)
    XCTAssertFalse(spread(1200, beside: false).wide)
    XCTAssertTrue(spread(834).wide)
    XCTAssertTrue(spread(1210).wide)
  }

  func testTheTextStaysCentredWhenTheMarginHasRoom() {
    let wide = spread(1210)
    XCTAssertTrue(wide.centred && wide.map)
    XCTAssertEqual(wide.text, 660)
    XCTAssertEqual(wide.lead, wide.side)
    let narrow = spread(834)
    XCTAssertFalse(narrow.centred || narrow.map)
  }

  func testTheSpreadNeverOutgrowsThePage() {
    for width in stride(from: 800.0, through: 1400, by: 7) {
      for choice in [520.0, 660, 800] {
        let page = spread(width, choice)
        XCTAssertLessThanOrEqual(
          page.lead + page.text + page.side, width - 40, "\(width) \(choice)")
        XCTAssertGreaterThanOrEqual(page.text, 440)
      }
    }
  }
}
