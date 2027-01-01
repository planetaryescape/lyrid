import Foundation
import LyridEffect
import XCTest

final class NarrationQueueLifecycleTests: XCTestCase {
  @MainActor
  func testPauseRetainsTheCurrentItemAndResumeDoesNotRestartIt() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [8, 3])
    let initial = try XCTUnwrap(queue.checkpoint)

    queue.pause(for: initial.runID)
    queue.pause(for: initial.runID)
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 0)
    XCTAssertEqual(queue.checkpoint?.paragraphIndex, 8)
    XCTAssertTrue(queue.checkpoint?.runID === initial.runID)
    XCTAssertEqual(initial.phase, .running)

    queue.resume(for: initial.runID)
    queue.resume(for: initial.runID)
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(driver.events, [.start(8)])
    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(8), .start(3)])
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertTrue(queue.checkpoint?.runID === initial.runID)
  }

  @MainActor
  func testPausedCompletionsAdvanceOnceAcrossRepeatedIndices() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [8, 8, -2])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    queue.pause(for: runID)
    driver.completions[0]()
    driver.completions[0]()

    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertEqual(queue.checkpoint?.paragraphIndex, 8)
    XCTAssertEqual(driver.events, [.start(8)])
    queue.resume(for: runID)
    queue.resume(for: runID)
    XCTAssertEqual(driver.events, [.start(8), .start(8)])

    queue.pause(for: runID)
    driver.completions[0]()
    driver.completions[1]()
    driver.completions[1]()
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 2)
    XCTAssertEqual(queue.checkpoint?.paragraphIndex, -2)
    XCTAssertEqual(driver.events, [.start(8), .start(8)])
    queue.resume(for: runID)
    driver.completions[2]()
    for completion in driver.completions { completion() }
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 3)
    XCTAssertNil(queue.checkpoint?.paragraphIndex)
    XCTAssertEqual(driver.events, [.start(8), .start(8), .start(-2)])
  }

  @MainActor
  func testCompletionAndCancellationDoNotConflateParagraphZero() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [0])
    let first = try XCTUnwrap(queue.checkpoint)
    driver.completions[0]()
    queue.cancel()
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
    XCTAssertNil(queue.checkpoint?.paragraphIndex)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertTrue(queue.checkpoint?.runID === first.runID)
    XCTAssertEqual(first.phase, .running)
    XCTAssertEqual(first.paragraphIndex, 0)
    XCTAssertEqual(driver.events, [.start(0)])

    queue.replace(paragraphIndices: [0])
    let second = try XCTUnwrap(queue.checkpoint)
    XCTAssertFalse(second.runID === first.runID)
    queue.cancel(for: second.runID)
    driver.completions[1]()
    queue.resume(for: second.runID)
    XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
    XCTAssertEqual(queue.checkpoint?.paragraphIndex, 0)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 0)
    XCTAssertTrue(queue.checkpoint?.runID === second.runID)
    XCTAssertEqual(driver.events, [.start(0), .start(0), .cancel])
  }

  @MainActor
  func testStaleRunControlsAndCallbacksCannotAffectAReplacement() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [4, 4])
    let old = try XCTUnwrap(queue.checkpoint).runID
    let interruption = try XCTUnwrap(queue.beginInterruption(for: old))
    queue.replace(paragraphIndices: [4, 9])
    let current = try XCTUnwrap(queue.checkpoint).runID

    queue.pause(for: old)
    queue.resume(for: old)
    queue.routeLost(for: old)
    queue.cancel(for: old)
    XCTAssertNil(queue.beginInterruption(for: old))
    queue.endInterruption(interruption, shouldResume: true)
    driver.completions[0]()
    XCTAssertTrue(queue.checkpoint?.runID === current)
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 0)
    XCTAssertEqual(driver.events, [.start(4), .cancel, .start(4)])

    driver.completions[1]()
    driver.completions[1]()
    XCTAssertEqual(driver.events, [.start(4), .cancel, .start(4), .start(9)])
    queue.cancel(for: current)
    driver.completions[2]()
    queue.resume(for: current)
    XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
    XCTAssertEqual(driver.events, [.start(4), .cancel, .start(4), .start(9), .cancel])
  }

  @MainActor
  func testInterruptionRequiresPriorRunningIntentAndResumePermission() async throws {
    for initiallyPaused in [false, true] {
      for permitted in [false, true] {
        let driver = LifecycleDriver()
        let queue = NarrationQueue(driver: driver)
        queue.replace(paragraphIndices: [1, 2])
        let runID = try XCTUnwrap(queue.checkpoint).runID
        if initiallyPaused { queue.pause(for: runID) }
        let interruption = try XCTUnwrap(queue.beginInterruption(for: runID))
        XCTAssertTrue(queue.beginInterruption(for: runID) === interruption)
        XCTAssertEqual(queue.checkpoint?.phase, .interrupted)
        driver.completions[0]()
        driver.completions[0]()
        XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
        XCTAssertEqual(driver.events, [.start(1)])

        queue.endInterruption(interruption, shouldResume: permitted)
        queue.endInterruption(interruption, shouldResume: true)
        if permitted && !initiallyPaused {
          XCTAssertEqual(queue.checkpoint?.phase, .running)
          XCTAssertEqual(driver.events, [.start(1), .start(2)])
        } else {
          XCTAssertEqual(queue.checkpoint?.phase, .paused)
          XCTAssertEqual(driver.events, [.start(1)])
          queue.resume(for: runID)
        }
        XCTAssertEqual(driver.events, [.start(1), .start(2)])
        driver.completions[1]()
        queue.endInterruption(interruption, shouldResume: true)
        XCTAssertEqual(queue.checkpoint?.phase, .completed)
      }
    }
  }

  @MainActor
  func testManualPauseAndRouteLossClearAutomaticResumeIntent() async throws {
    for loseRoute in [false, true] {
      let driver = LifecycleDriver()
      let queue = NarrationQueue(driver: driver)
      queue.replace(paragraphIndices: [1, 2])
      let runID = try XCTUnwrap(queue.checkpoint).runID
      let interruption = try XCTUnwrap(queue.beginInterruption(for: runID))
      if loseRoute {
        queue.routeLost(for: runID)
      } else {
        queue.pause(for: runID)
      }
      XCTAssertTrue(queue.beginInterruption(for: runID) === interruption)
      queue.resume(for: runID)
      XCTAssertEqual(queue.checkpoint?.phase, .interrupted)
      driver.completions[0]()
      queue.endInterruption(interruption, shouldResume: true)
      XCTAssertEqual(queue.checkpoint?.phase, .paused)
      XCTAssertEqual(driver.events, [.start(1)])
      queue.resume(for: runID)
      XCTAssertEqual(driver.events, [.start(1), .start(2)])
    }
  }

  @MainActor
  func testAnOldInterruptionEndCannotEndANewerInterruption() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1, 2])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    let old = try XCTUnwrap(queue.beginInterruption(for: runID))
    queue.endInterruption(old, shouldResume: false)
    queue.resume(for: runID)
    let current = try XCTUnwrap(queue.beginInterruption(for: runID))
    XCTAssertFalse(current === old)
    queue.endInterruption(old, shouldResume: true)
    XCTAssertEqual(queue.checkpoint?.phase, .interrupted)
    driver.completions[0]()
    XCTAssertEqual(driver.events, [.start(1)])
    queue.endInterruption(current, shouldResume: true)
    XCTAssertEqual(driver.events, [.start(1), .start(2)])
  }

  @MainActor
  func testSynchronousControlsAndDuplicateCompletionsKeepTheDrainBounded() async {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    driver.onStart = { [weak queue, weak driver] index in
      guard let queue, let driver, let runID = queue.checkpoint?.runID else {
        XCTFail("Missing active synthetic run")
        return
      }
      let completion = driver.completions[driver.completions.count - 1]
      if index.isMultiple(of: 2) {
        queue.pause(for: runID)
        completion()
        completion()
        queue.resume(for: runID)
      } else {
        guard let interruption = queue.beginInterruption(for: runID) else {
          XCTFail("Missing synthetic interruption")
          return
        }
        completion()
        completion()
        queue.endInterruption(interruption, shouldResume: true)
      }
      completion()
    }
    let indices = Array(0..<10_000)
    queue.replace(paragraphIndices: indices)
    XCTAssertEqual(driver.events, indices.map { .start($0) })
    XCTAssertEqual(driver.maximumStartDepth, 1)
    XCTAssertEqual(driver.cancelsDuringStart, 0)
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, indices.count)
  }

  @MainActor
  func testReplacementDuringCancelWaitsForCancelAndKeepsTheLatestRun() async {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1, 2])
    let oldCompletion = driver.completions[0]
    driver.onCancel = { [weak queue, weak driver] in
      guard let queue, let driver else {
        XCTFail("Missing synthetic owner")
        return
      }
      driver.onCancel = nil
      oldCompletion()
      queue.replace(paragraphIndices: [9])
      XCTAssertEqual(driver.events, [.start(1), .cancel])
    }
    queue.replace(paragraphIndices: [3, 4])
    XCTAssertEqual(driver.events, [.start(1), .cancel, .start(9)])
    XCTAssertEqual(driver.startsDuringCancel, 0)
    XCTAssertEqual(driver.maximumCancelDepth, 1)
    oldCompletion()
    driver.completions[1]()
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
  }

  @MainActor
  func testCancellationDuringStartDoesNotNestDriverCallsOrStartAReplacement() async {
    for replaceFirst in [false, true] {
      let driver = LifecycleDriver()
      let queue = NarrationQueue(driver: driver)
      driver.onStart = { [weak queue, weak driver] _ in
        guard let queue, let driver else {
          XCTFail("Missing synthetic owner")
          return
        }
        driver.onStart = nil
        if replaceFirst { queue.replace(paragraphIndices: [5]) }
        queue.cancel()
        driver.completions[0]()
        driver.completions[0]()
      }
      queue.replace(paragraphIndices: [1, 2])
      XCTAssertEqual(driver.events, [.start(1), .cancel])
      XCTAssertEqual(driver.cancelsDuringStart, 0)
      XCTAssertEqual(driver.maximumCancelDepth, 1)
      XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
      queue.replace(paragraphIndices: [7])
      driver.completions[0]()
      XCTAssertEqual(driver.events, [.start(1), .cancel, .start(7)])
    }
  }

  @MainActor
  func testEmptyReplacementAndCancellationOfAPendingItemStayIdle() async throws {
    let driver = LifecycleDriver()
    let queue = NarrationQueue(driver: driver)
    XCTAssertNil(queue.checkpoint)
    queue.replace(paragraphIndices: [])
    XCTAssertNil(queue.checkpoint)
    queue.replace(paragraphIndices: [4, 6])
    let old = try XCTUnwrap(queue.checkpoint).runID
    queue.pause(for: old)
    driver.completions[0]()
    queue.cancel(for: old)
    queue.resume(for: old)
    XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
    XCTAssertEqual(queue.checkpoint?.paragraphIndex, 6)
    XCTAssertEqual(driver.events, [.start(4)])
    queue.replace(paragraphIndices: [])
    XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
    queue.replace(paragraphIndices: [4])
    XCTAssertFalse(queue.checkpoint?.runID === old)
    queue.replace(paragraphIndices: [])
    for completion in driver.completions { completion() }
    queue.cancel()
    XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
    XCTAssertEqual(driver.events, [.start(4), .start(4), .cancel])
  }
}

@MainActor
private final class LifecycleDriver: NarrationQueueDriver {
  enum Event: Equatable {
    case start(Int)
    case cancel
  }

  var events: [Event] = []
  var completions: [@MainActor () -> Void] = []
  var onStart: (@MainActor (Int) -> Void)?
  var onCancel: (@MainActor () -> Void)?
  var maximumStartDepth = 0
  var maximumCancelDepth = 0
  var startsDuringCancel = 0
  var cancelsDuringStart = 0
  private var startDepth = 0
  private var cancelDepth = 0

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    startDepth += 1
    maximumStartDepth = max(maximumStartDepth, startDepth)
    if cancelDepth > 0 { startsDuringCancel += 1 }
    defer { startDepth -= 1 }
    events.append(.start(paragraphIndex))
    completions.append(completion)
    onStart?(paragraphIndex)
  }

  func cancel() {
    cancelDepth += 1
    maximumCancelDepth = max(maximumCancelDepth, cancelDepth)
    if startDepth > 0 { cancelsDuringStart += 1 }
    defer { cancelDepth -= 1 }
    events.append(.cancel)
    onCancel?()
  }
}
