import XCTest

@testable import Marginalia

@MainActor final class FeedbackTests: XCTestCase {
  private var store: UserDefaults!
  private var felt = 0
  private var heard = 0

  override func setUp() async throws {
    store = UserDefaults(suiteName: UUID().uuidString)!
    (felt, heard) = (0, 0)
  }

  private func feedback(still: Bool = false) -> Feedback {
    let feedback = Feedback(store: store)
    feedback.still = { still }
    feedback.buzz = { self.felt += 1 }
    feedback.click = { self.heard += 1 }
    return feedback
  }

  func testStartsWithHapticsOnlyAndKeepsChoices() {
    let first = feedback()
    first.tap()
    XCTAssertEqual([felt, heard], [1, 0])
    first.haptics = false
    first.sound = true
    let second = feedback()
    second.tap()
    XCTAssertEqual([felt, heard], [1, 1])
  }

  func testStaysStillWithReduceMotion() {
    let feedback = feedback(still: true)
    feedback.sound = true
    feedback.tap()
    XCTAssertEqual([felt, heard], [0, 0])
  }

  func testTheTapIsAShortQuietWave() {
    let wave = TapSound.wave()
    let samples = wave.dropFirst(44)
    XCTAssertEqual(String(decoding: wave.prefix(4), as: UTF8.self), "RIFF")
    XCTAssertEqual(samples.count, TapSound.rate / 20 * 2)
    let levels = stride(from: samples.startIndex, to: samples.endIndex, by: 2).map {
      abs(Int(Int16(bitPattern: UInt16(samples[$0]) | UInt16(samples[$0 + 1]) << 8)))
    }
    XCTAssertGreaterThan(levels.max() ?? 0, 200)
    XCTAssertLessThan(levels.max() ?? .max, 400)
    XCTAssertLessThan(levels.suffix(100).max() ?? .max, 8)
  }
}
