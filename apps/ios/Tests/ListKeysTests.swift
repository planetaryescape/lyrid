import XCTest

@testable import Marginalia

final class ListKeysTests: XCTestCase {
  func testTheCursorStepsAndStopsAtTheEnds() {
    let ids = ["a", "b", "c"]
    XCTAssertEqual(ListStop.step(ids, from: nil, by: 1), "a")
    XCTAssertEqual(ListStop.step(ids, from: nil, by: -1), "a")
    XCTAssertEqual(ListStop.step(ids, from: "a", by: 1), "b")
    XCTAssertEqual(ListStop.step(ids, from: "a", by: -1), "a")
    XCTAssertEqual(ListStop.step(ids, from: "c", by: 1), "c")
    XCTAssertEqual(ListStop.step(ids, from: "gone", by: 1), "a")
    XCTAssertNil(ListStop.step([], from: "a", by: 1))
  }

  func testShelvesTurnRoundAtBothEnds() throws {
    let first = try XCTUnwrap(AccountShelf.allCases.first)
    let last = try XCTUnwrap(AccountShelf.allCases.last)
    XCTAssertEqual(first.turned(-1), last)
    XCTAssertEqual(last.turned(1), first)
  }
}
