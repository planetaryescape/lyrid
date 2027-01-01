import Foundation
import XCTest

@testable import LyridEffect

final class NarrationQueueTests: XCTestCase {
  @MainActor
  func testAdvancesOncePerItemInSuppliedOrderIncludingRepeatedIndices() async {
    let driver = QueueTestDriver()
    let queue = NarrationQueue(driver: driver)

    queue.replace(paragraphIndices: [8, -3, 8])
    XCTAssertEqual(driver.events, [.start(8)])

    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(8), .start(-3)])
    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(8), .start(-3)])

    driver.completions[1]()
    XCTAssertEqual(driver.events, [.start(8), .start(-3), .start(8)])
    driver.completions[0]()
    driver.completions[1]()
    XCTAssertEqual(driver.events, [.start(8), .start(-3), .start(8)])

    driver.completions[2]()
    for completion in driver.completions { completion() }
    queue.cancel()
    XCTAssertEqual(driver.events, [.start(8), .start(-3), .start(8)])

    queue.replace(paragraphIndices: [8, 10])
    for completion in driver.completions.prefix(3) { completion() }
    XCTAssertEqual(driver.events, [.start(8), .start(-3), .start(8), .start(8)])
    driver.completions[3]()
    driver.completions[3]()
    driver.completions[4]()
    XCTAssertEqual(driver.events, [.start(8), .start(-3), .start(8), .start(8), .start(10)])
  }

  @MainActor
  func testCancelInvalidatesBeforeDriverCallbackAndIgnoresLateCompletions() async {
    let driver = QueueTestDriver()
    let queue = NarrationQueue(driver: driver)
    driver.completeOnCancel = true

    queue.replace(paragraphIndices: [4, 5, 6])
    driver.completions[0]()
    queue.cancel()
    for completion in driver.completions { completion() }
    queue.cancel()
    XCTAssertEqual(driver.events, [.start(4), .start(5), .cancel])

    queue.replace(paragraphIndices: [5, 9])
    driver.completions[1]()
    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(4), .start(5), .cancel, .start(5)])
    driver.completions[2]()
    XCTAssertEqual(driver.events, [.start(4), .start(5), .cancel, .start(5), .start(9)])
    driver.completions[3]()
  }

  @MainActor
  func testReplaceCancelsOldRunAndIgnoresItsCallbacksAtEveryNewItem() async {
    let driver = QueueTestDriver()
    let queue = NarrationQueue(driver: driver)
    driver.completeOnCancel = true

    queue.replace(paragraphIndices: [2, 7, 11])
    driver.completions[0]()
    queue.replace(paragraphIndices: [7, 2])
    let expected: [QueueTestDriver.Event] = [.start(2), .start(7), .cancel, .start(7)]
    XCTAssertEqual(driver.events, expected)

    driver.completions[0]()
    driver.completions[1]()
    XCTAssertEqual(driver.events, expected)
    driver.completions[2]()
    XCTAssertEqual(driver.events, expected + [.start(2)])
    driver.completions[0]()
    driver.completions[1]()
    driver.completions[2]()
    XCTAssertEqual(driver.events, expected + [.start(2)])

    driver.completions[3]()
    for completion in driver.completions { completion() }
    XCTAssertEqual(driver.events, expected + [.start(2)])
  }

  @MainActor
  func testEmptyQueueIsIdleAndEmptyReplacementCancelsActiveRun() async {
    let driver = QueueTestDriver()
    let queue = NarrationQueue(driver: driver)
    driver.completeOnCancel = true

    queue.cancel()
    queue.replace(paragraphIndices: [])
    queue.cancel()
    XCTAssertEqual(driver.events, [])

    queue.replace(paragraphIndices: [3, 4])
    queue.replace(paragraphIndices: [])
    driver.completions[0]()
    queue.replace(paragraphIndices: [])
    queue.cancel()
    XCTAssertEqual(driver.events, [.start(3), .cancel])

    queue.replace(paragraphIndices: [3])
    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(3), .cancel, .start(3)])
    driver.completions[1]()
    queue.replace(paragraphIndices: [])
    XCTAssertEqual(driver.events, [.start(3), .cancel, .start(3)])
  }

  @MainActor
  func testSynchronousDuplicateCompletionsDrainWithoutRecursiveDriverStarts() async {
    let driver = QueueTestDriver()
    let queue = NarrationQueue(driver: driver)
    driver.completeOnStart = true
    let indices = Array(0..<10_000)

    queue.replace(paragraphIndices: indices)
    XCTAssertEqual(driver.events, indices.map { .start($0) })
    XCTAssertEqual(driver.maximumStartDepth, 1)
    for completion in driver.completions { completion() }
    queue.cancel()
    XCTAssertEqual(driver.events.count, indices.count)

    queue.replace(paragraphIndices: [0])
    XCTAssertEqual(driver.events, indices.map { .start($0) } + [.start(0)])
  }
}

@MainActor
private final class QueueTestDriver: NarrationQueueDriver {
  enum Event: Equatable {
    case start(Int)
    case cancel
  }

  var events: [Event] = []
  var completions: [@MainActor () -> Void] = []
  var completeOnStart = false
  var completeOnCancel = false
  var maximumStartDepth = 0
  private var startDepth = 0

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    startDepth += 1
    maximumStartDepth = max(maximumStartDepth, startDepth)
    defer { startDepth -= 1 }
    events.append(.start(paragraphIndex))
    completions.append(completion)
    if completeOnStart {
      completion()
      completion()
    }
  }

  func cancel() {
    events.append(.cancel)
    if completeOnCancel { completions.last?() }
  }
}
