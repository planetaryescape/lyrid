import XCTest

@testable import Marginalia

@MainActor final class NarrationKindTests: XCTestCase {
  private func picture(_ words: String) -> LineLook.Picture {
    .init(url: URL(string: "https://example.com/\(words.count).png")!, words: words)
  }

  func testEachBlockSaysWhatItIs() {
    let looks: [Int: LineLook] = [
      0: LineLook(block: .heading(2)), 2: LineLook(block: .item(marker: "1.", depth: 0)),
      3: LineLook(block: .cell(row: 0, column: 0, header: true)), 4: LineLook(block: .code),
      5: LineLook(block: .quote),
    ]
    let parts = SpeechSegment.split(
      ["Title", "Text", "Item", "Cell", "let a = 1", "Quote"], looks: looks)
    XCTAssertEqual(parts.map(\.kind), ["heading", "prose", "list", "table", "code", "prose"])
    XCTAssertEqual(parts.map(\.paragraph), Array(0...5))
  }

  func testPicturesAreReadOnlyWhenTheSourceDescribesThemOnce() {
    let looks: [Int: LineLook] = [
      0: LineLook(after: [picture("A red barn"), picture(""), picture("The caption")]),
      1: LineLook(block: .caption),
    ]
    let parts = SpeechSegment.split(["Text", "The caption"], looks: looks)
    XCTAssertEqual(
      parts.map(\.text),
      ["Text", "Image description provided by the source: A red barn", "The caption"])
    XCTAssertEqual(parts.map(\.kind), ["prose", "image", "prose"])
    XCTAssertNil(parts[1].range)
    XCTAssertEqual(parts.map(\.paragraph), [0, 0, 1])
  }

  func testSpeedsMoveInSmallSteps() {
    XCTAssertEqual(Narrator.snapped(1.13), 1.15)
    XCTAssertEqual(Narrator.snapped(0.2), 0.8)
    XCTAssertEqual(Narrator.snapped(3), 2)
    XCTAssertEqual(
      [1, 1.2, 1.75].map { Narrator.name(Narrator.snapped($0)) }, ["1×", "1.2×", "1.75×"])
  }
}
