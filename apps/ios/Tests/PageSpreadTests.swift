import SwiftUI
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

  func testTheMapNeedsRoomBesideTheTextAndNotes() {
    XCTAssertFalse(spread(1133).map)
    XCTAssertFalse(spread(1159).map)
    XCTAssertTrue(spread(1160).map)
    XCTAssertTrue(spread(1376).map)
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

  @MainActor func testALongNoteMakesRoomInsteadOfCoveringTheNextParagraph() {
    func height(text: Double, note: Double) -> Double {
      let row = SpreadRow(column: 236) {
        Color.clear.frame(height: text)
        ViewThatFits(in: .vertical) { Color.clear.frame(height: note) }
      }
      return UIHostingController(rootView: row).sizeThatFits(in: CGSize(width: 800, height: 5_000))
        .height
    }
    XCTAssertEqual(height(text: 120, note: 40), 120, accuracy: 1)
    XCTAssertEqual(height(text: 50, note: 180), 180, accuracy: 1)
  }

  func testEveryMarginNoteIsReachedWhenTwoShareAParagraph() {
    var story = Story(title: "Tides", url: nil, paragraphs: ["One two", "Three"])
    story.remarks = [("a", "One", 0), ("b", "two", 0), ("c", "Three", 1)].map {
      Annotation(id: $0.0, type: "crux", anchorText: $0.1, content: "Note", paragraph: $0.2)
    }
    func next(_ last: String?, _ place: Int, _ here: Bool, _ direction: Int) -> String? {
      story.remark(after: last, at: place, including: here, direction: direction)?.id
    }
    XCTAssertEqual(next(nil, 0, true, 1), "a")
    XCTAssertEqual(next("a", 0, false, 1), "b")
    XCTAssertEqual(next("b", 0, false, 1), "c")
    XCTAssertNil(next("c", 1, false, 1))
    XCTAssertEqual(next("c", 1, false, -1), "b")
    XCTAssertEqual(next("b", 0, false, -1), "a")
    XCTAssertEqual(next(nil, 1, false, -1), "b")
  }

  func testCloseShortcutsIncludeEscapeAndCommandPeriod() {
    let actions = KeyAction.close {}
    let hasEscape = actions.contains { $0.key == .escape && $0.modifiers.isEmpty }
    let hasCommandPeriod = actions.contains { $0.key == "." && $0.modifiers == .command }
    XCTAssertTrue(hasEscape)
    XCTAssertTrue(hasCommandPeriod)
    XCTAssertTrue(ReaderError.device.rawValue.contains("Answer with"))
    XCTAssertFalse(ReaderError.device.rawValue.contains("Account models"))
  }
}
