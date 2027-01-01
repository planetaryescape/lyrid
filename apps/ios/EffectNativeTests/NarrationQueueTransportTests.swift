import Foundation
import LyridEffect
import XCTest

final class NarrationQueueTransportTests: XCTestCase {
  @MainActor
  func testPauseStopsProgressAndResumeContinuesTheSameItem() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [8, 8])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    driver.tick()
    queue.routeLost(for: runID)
    queue.pause(for: runID)
    queue.routeLost(for: runID)
    driver.tick()
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    queue.resume(for: runID)
    queue.resume(for: runID)
    driver.tick()
    XCTAssertEqual(driver.progress, [2])
    XCTAssertEqual(queue.checkpoint?.transportState, .running)
    XCTAssertEqual(driver.events, [.start(8), .pause, .resume])

    driver.complete(0)
    driver.complete(0)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    queue.pause(for: runID)
    driver.tick()
    XCTAssertEqual(driver.progress, [2, 0])
    driver.complete(1)
    queue.resume(for: runID)
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
    XCTAssertNil(queue.checkpoint?.transportState)
    XCTAssertNil(queue.checkpoint?.paragraphIndex)
    XCTAssertEqual(driver.events, [.start(8), .pause, .resume, .start(8), .pause])
  }

  @MainActor
  func testStartCancelOnlyDriverReportsUnsupportedTransportControls() async throws {
    let driver = LegacyDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    XCTAssertEqual(queue.checkpoint?.transportState, .unsupported)
    queue.pause(for: runID)
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.transportState, .unsupported)
    queue.resume(for: runID)
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(queue.checkpoint?.transportState, .unsupported)
    XCTAssertEqual(driver.starts, [1])
    queue.cancel()
    XCTAssertEqual(driver.cancels, 1)
    XCTAssertNil(queue.checkpoint?.transportState)
  }

  @MainActor
  func testInterruptionsPauseOnceAndRequireBothResumePermissions() async throws {
    for initiallyPaused in [false, true] {
      for permitted in [false, true] {
        let driver = TransportDriver()
        let queue = NarrationQueue(driver: driver)
        queue.replace(paragraphIndices: [1])
        let runID = try XCTUnwrap(queue.checkpoint).runID
        if initiallyPaused { queue.pause(for: runID) }
        let token = try XCTUnwrap(queue.beginInterruption(for: runID))
        XCTAssertTrue(queue.beginInterruption(for: runID) === token)
        queue.resume(for: runID)
        driver.tick()
        XCTAssertEqual(driver.progress, [0])
        XCTAssertEqual(driver.events, [.start(1), .pause])
        XCTAssertEqual(queue.checkpoint?.phase, .interrupted)
        XCTAssertEqual(queue.checkpoint?.transportState, .paused)
        queue.endInterruption(token, shouldResume: permitted)
        queue.endInterruption(token, shouldResume: true)
        if permitted && !initiallyPaused {
          XCTAssertEqual(driver.events, [.start(1), .pause, .resume])
          XCTAssertEqual(queue.checkpoint?.transportState, .running)
        } else {
          XCTAssertEqual(driver.events, [.start(1), .pause])
          XCTAssertEqual(queue.checkpoint?.transportState, .paused)
          queue.resume(for: runID)
        }
        driver.tick()
        XCTAssertEqual(driver.progress, [1])
        XCTAssertEqual(driver.events, [.start(1), .pause, .resume])
      }
    }
  }

  @MainActor
  func testManualPauseAndRouteLossSuppressAutomaticTransportResume() async throws {
    for loseRoute in [false, true] {
      let driver = TransportDriver()
      let queue = NarrationQueue(driver: driver)
      queue.replace(paragraphIndices: [1])
      let runID = try XCTUnwrap(queue.checkpoint).runID
      let token = try XCTUnwrap(queue.beginInterruption(for: runID))
      if loseRoute {
        queue.routeLost(for: runID)
      } else {
        queue.pause(for: runID)
      }
      XCTAssertTrue(queue.beginInterruption(for: runID) === token)
      queue.endInterruption(token, shouldResume: true)
      driver.tick()
      XCTAssertEqual(driver.progress, [0])
      XCTAssertEqual(driver.events, [.start(1), .pause])
      XCTAssertEqual(queue.checkpoint?.phase, .paused)
      queue.resume(for: runID)
      driver.tick()
      XCTAssertEqual(driver.progress, [1])
      XCTAssertEqual(driver.events, [.start(1), .pause, .resume])
    }
  }

  @MainActor
  func testRefusedControlsDoNotClaimTheRequestedTransportStateOrSpin() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    driver.refusePause = true
    queue.pause(for: runID)
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.transportState, .running)
    driver.tick()
    XCTAssertEqual(driver.progress, [1])
    queue.resume(for: runID)
    driver.refusePause = false
    queue.pause(for: runID)
    driver.refuseResume = true
    queue.resume(for: runID)
    driver.tick()
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume, .pause, .resume])
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testExplicitResumeRetriesARefusalWithoutRestartingOrDuplicatingSuccess() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    queue.pause(for: runID)
    driver.refuseResume = true
    queue.resume(for: runID)
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume])

    driver.refuseResume = false
    queue.resume(for: runID)
    queue.resume(for: runID)
    driver.tick()
    XCTAssertEqual(queue.checkpoint?.transportState, .running)
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume, .resume])
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testExplicitPauseAndRouteLossCanRetryARefusedPause() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    driver.refusePause = true
    queue.pause(for: runID)
    XCTAssertEqual(driver.events, [.start(1), .pause])
    queue.routeLost(for: runID)
    driver.tick()
    XCTAssertEqual(driver.events, [.start(1), .pause, .pause])
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(queue.checkpoint?.transportState, .running)

    driver.refusePause = false
    queue.pause(for: runID)
    queue.pause(for: runID)
    queue.routeLost(for: runID)
    driver.tick()
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(driver.events, [.start(1), .pause, .pause, .pause])
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testExplicitResumeRetriesAnInterruptionResumeRefusal() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    let token = try XCTUnwrap(queue.beginInterruption(for: runID))
    driver.refuseResume = true
    queue.endInterruption(token, shouldResume: true)
    queue.endInterruption(token, shouldResume: true)
    XCTAssertEqual(queue.checkpoint?.phase, .running)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume])

    driver.refuseResume = false
    queue.resume(for: runID)
    queue.resume(for: runID)
    driver.tick()
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(queue.checkpoint?.transportState, .running)
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume, .resume])
  }

  @MainActor
  func testExplicitPauseRetriesDuringInterruptionAndClearsAutomaticResume() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    driver.refusePause = true
    let token = try XCTUnwrap(queue.beginInterruption(for: runID))
    XCTAssertTrue(queue.beginInterruption(for: runID) === token)
    queue.resume(for: runID)
    XCTAssertEqual(driver.events, [.start(1), .pause])
    XCTAssertEqual(queue.checkpoint?.transportState, .running)

    driver.refusePause = false
    queue.routeLost(for: runID)
    XCTAssertTrue(queue.beginInterruption(for: runID) === token)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    queue.endInterruption(token, shouldResume: true)
    driver.tick()
    XCTAssertEqual(driver.progress, [0])
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertEqual(driver.events, [.start(1), .pause, .pause])
    queue.resume(for: runID)
    driver.tick()
    XCTAssertEqual(driver.progress, [1])
    XCTAssertEqual(driver.events, [.start(1), .pause, .pause, .resume])
  }

  @MainActor
  func testReentrantRepeatedRequestsCannotAutomaticallyRetryARefusal() async throws {
    for duringResume in [false, true] {
      let driver = TransportDriver()
      let queue = NarrationQueue(driver: driver)
      queue.replace(paragraphIndices: [1])
      let runID = try XCTUnwrap(queue.checkpoint).runID
      if duringResume { queue.pause(for: runID) }
      let action: @MainActor () -> Void = { [weak queue] in
        if duringResume {
          queue?.resume(for: runID)
        } else {
          queue?.pause(for: runID)
        }
      }
      if duringResume {
        driver.refuseResume = true
        driver.onResume = action
      } else {
        driver.refusePause = true
        driver.onPause = action
      }
      action()
      var expected: [TransportDriver.Event] = [.start(1)]
      if duringResume { expected.append(.pause) }
      expected.append(duringResume ? .resume : .pause)
      XCTAssertEqual(driver.events, expected)

      driver.refusePause = false
      driver.refuseResume = false
      action()
      action()
      expected.append(duringResume ? .resume : .pause)
      XCTAssertEqual(driver.events, expected)
      XCTAssertEqual(queue.checkpoint?.transportState, duringResume ? .running : .paused)
      XCTAssertEqual(driver.maximumDepth, 1)
    }
  }

  @MainActor
  func testStaleControlsAndCallbacksCannotTouchAReplacementTransport() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [4])
    let old = try XCTUnwrap(queue.checkpoint).runID
    let token = try XCTUnwrap(queue.beginInterruption(for: old))
    queue.replace(paragraphIndices: [4])
    let current = try XCTUnwrap(queue.checkpoint).runID
    queue.pause(for: old)
    queue.resume(for: old)
    queue.routeLost(for: old)
    queue.cancel(for: old)
    XCTAssertNil(queue.beginInterruption(for: old))
    queue.endInterruption(token, shouldResume: true)
    driver.complete(0)
    XCTAssertEqual(driver.events, [.start(4), .pause, .cancel, .start(4)])
    XCTAssertTrue(queue.checkpoint?.runID === current)
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    queue.pause(for: current)
    driver.refuseResume = true
    queue.resume(for: current)
    XCTAssertEqual(driver.events, [.start(4), .pause, .cancel, .start(4), .pause, .resume])
    queue.pause(for: old)
    queue.resume(for: old)
    queue.routeLost(for: old)
    queue.endInterruption(token, shouldResume: true)
    XCTAssertEqual(driver.events, [.start(4), .pause, .cancel, .start(4), .pause, .resume])
    driver.refuseResume = false
    queue.resume(for: current)
    XCTAssertEqual(queue.checkpoint?.transportState, .running)
    XCTAssertEqual(
      driver.events, [.start(4), .pause, .cancel, .start(4), .pause, .resume, .resume])
  }

  @MainActor
  func testCompletionDuringPauseAdvancesOnceWithoutPausingTheNextItem() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [2, 2])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    driver.refusePause = true
    queue.pause(for: runID)
    driver.refusePause = false
    driver.onPause = { [weak driver] in
      driver?.complete(0)
      driver?.complete(0)
    }
    queue.pause(for: runID)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertNil(queue.checkpoint?.transportState)
    XCTAssertEqual(driver.events, [.start(2), .pause, .pause])
    queue.resume(for: runID)
    XCTAssertEqual(driver.events, [.start(2), .pause, .pause, .start(2)])
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testCompletionDuringResumeCannotApplyTheOldResultToTheNextItem() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [2, 2])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    queue.pause(for: runID)
    driver.refuseResume = true
    queue.resume(for: runID)
    driver.onResume = { [weak driver] in
      driver?.complete(0)
      driver?.complete(0)
    }
    queue.resume(for: runID)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, 1)
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    XCTAssertEqual(driver.events, [.start(2), .pause, .resume, .resume, .start(2)])
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testCancellationAndReplacementDuringEitherControlInvalidateItsResult() async throws {
    for duringResume in [false, true] {
      for replace in [false, true] {
        let driver = TransportDriver()
        let queue = NarrationQueue(driver: driver)
        queue.replace(paragraphIndices: [1, 2])
        let runID = try XCTUnwrap(queue.checkpoint).runID
        if duringResume { queue.pause(for: runID) }
        if duringResume {
          driver.refuseResume = true
          queue.resume(for: runID)
          driver.refuseResume = false
        } else {
          driver.refusePause = true
          queue.pause(for: runID)
          driver.refusePause = false
        }
        let action: @MainActor () -> Void = { [weak queue, weak driver] in
          if replace {
            queue?.replace(paragraphIndices: [7])
          } else {
            queue?.cancel()
          }
          driver?.complete(0)
          driver?.complete(0)
        }
        if duringResume {
          driver.onResume = action
          queue.resume(for: runID)
        } else {
          driver.onPause = action
          queue.pause(for: runID)
        }
        var expected: [TransportDriver.Event] = [.start(1), .pause]
        if duringResume { expected.append(.resume) }
        expected.append(duringResume ? .resume : .pause)
        expected.append(.cancel)
        if replace {
          expected.append(.start(7))
          XCTAssertEqual(queue.checkpoint?.phase, .running)
          XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
          XCTAssertFalse(queue.checkpoint?.runID === runID)
        } else {
          XCTAssertEqual(queue.checkpoint?.phase, .cancelled)
          XCTAssertNil(queue.checkpoint?.transportState)
        }
        XCTAssertEqual(driver.events, expected)
        XCTAssertEqual(driver.maximumDepth, 1)
      }
    }
  }

  @MainActor
  func testReentrantIntentChangesWaitForTheCurrentControlToReturn() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let runID = try XCTUnwrap(queue.checkpoint).runID
    var token: NarrationQueue.InterruptionID?
    driver.onPause = { [weak queue, weak driver] in
      driver?.onPause = nil
      queue?.resume(for: runID)
    }
    driver.onResume = { [weak queue, weak driver] in
      driver?.onResume = nil
      token = queue?.beginInterruption(for: runID)
      XCTAssertTrue(queue?.beginInterruption(for: runID) === token)
    }
    queue.pause(for: runID)
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume, .pause])
    XCTAssertEqual(queue.checkpoint?.phase, .interrupted)
    XCTAssertEqual(queue.checkpoint?.transportState, .paused)
    XCTAssertEqual(driver.maximumDepth, 1)
    queue.routeLost(for: runID)
    queue.endInterruption(try XCTUnwrap(token), shouldResume: true)
    XCTAssertEqual(driver.events, [.start(1), .pause, .resume, .pause])
  }

  @MainActor
  func testReplacementPausedDuringAControlWaitsWithoutInheritingItsResult() async throws {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    queue.replace(paragraphIndices: [1])
    let old = try XCTUnwrap(queue.checkpoint).runID
    driver.onPause = { [weak queue, weak driver] in
      queue?.replace(paragraphIndices: [7])
      if let current = queue?.checkpoint?.runID { queue?.pause(for: current) }
      driver?.complete(0)
    }
    queue.pause(for: old)
    let current = try XCTUnwrap(queue.checkpoint).runID
    XCTAssertFalse(current === old)
    XCTAssertEqual(queue.checkpoint?.phase, .paused)
    XCTAssertNil(queue.checkpoint?.transportState)
    XCTAssertEqual(driver.events, [.start(1), .pause, .cancel])
    queue.resume(for: current)
    XCTAssertEqual(driver.events, [.start(1), .pause, .cancel, .start(7)])
    XCTAssertEqual(queue.checkpoint?.transportState, .unconfirmed)
    XCTAssertEqual(driver.maximumDepth, 1)
  }

  @MainActor
  func testSynchronousControlCompletionsDrainWithoutNestedDriverCalls() async {
    let driver = TransportDriver()
    let queue = NarrationQueue(driver: driver)
    driver.onStart = { [weak queue] in
      if let runID = queue?.checkpoint?.runID { queue?.pause(for: runID) }
    }
    driver.onPause = { [weak queue, weak driver] in
      guard let queue, let driver, let runID = queue.checkpoint?.runID else {
        XCTFail("Missing synthetic run")
        return
      }
      let ordinal = driver.completions.count - 1
      driver.complete(ordinal)
      driver.complete(ordinal)
      queue.resume(for: runID)
    }
    let indices = Array(0..<10_000)
    queue.replace(paragraphIndices: indices)
    XCTAssertEqual(driver.events, indices.flatMap { [.start($0), .pause] })
    XCTAssertEqual(driver.maximumDepth, 1)
    XCTAssertEqual(queue.checkpoint?.phase, .completed)
    XCTAssertEqual(queue.checkpoint?.itemOrdinal, indices.count)
    XCTAssertNil(queue.checkpoint?.transportState)
  }
}

@MainActor
private final class TransportDriver: NarrationQueueTransportDriver {
  enum Event: Equatable {
    case start(Int)
    case pause
    case resume
    case cancel
  }

  var events: [Event] = []
  var completions: [@MainActor () -> Void] = []
  var progress: [Int] = []
  var refusePause = false
  var refuseResume = false
  var onStart: (@MainActor () -> Void)?
  var onPause: (@MainActor () -> Void)?
  var onResume: (@MainActor () -> Void)?
  var maximumDepth = 0
  private var depth = 0
  private var state: NarrationQueue.TransportState?
  private var activeItem: Int?

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    enter(.start(paragraphIndex))
    defer { depth -= 1 }
    activeItem = completions.count
    completions.append(completion)
    progress.append(0)
    state = .running
    onStart?()
  }

  func pause() -> NarrationQueue.TransportState {
    enter(.pause)
    defer { depth -= 1 }
    if !refusePause { state = .paused }
    let result = state ?? .unconfirmed
    onPause?()
    return result
  }

  func resume() -> NarrationQueue.TransportState {
    enter(.resume)
    defer { depth -= 1 }
    if !refuseResume { state = .running }
    let result = state ?? .unconfirmed
    onResume?()
    return result
  }

  func cancel() {
    enter(.cancel)
    defer { depth -= 1 }
    activeItem = nil
    state = nil
  }

  func tick() {
    if let activeItem, state == .running { progress[activeItem] += 1 }
  }

  func complete(_ ordinal: Int) {
    if activeItem == ordinal {
      activeItem = nil
      state = nil
    }
    completions[ordinal]()
  }

  private func enter(_ event: Event) {
    depth += 1
    maximumDepth = max(maximumDepth, depth)
    events.append(event)
  }
}

@MainActor
private final class LegacyDriver: NarrationQueueDriver {
  var starts: [Int] = []
  var cancels = 0

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    starts.append(paragraphIndex)
  }

  func cancel() {
    cancels += 1
  }
}
