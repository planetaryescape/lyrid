import Foundation

@MainActor
public protocol NarrationQueueDriver: AnyObject {
  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void)
  func cancel()
}

@MainActor
public final class NarrationQueue {
  public final class RunID {
    fileprivate init() {}
  }

  public final class InterruptionID {
    fileprivate init() {}
  }

  public enum Phase: Equatable {
    case running
    case paused
    case interrupted
    case completed
    case cancelled
  }

  public struct Checkpoint {
    public let runID: RunID
    public let itemOrdinal: Int
    public let paragraphIndex: Int?
    public let phase: Phase
  }

  private enum Mode {
    case running
    case paused
    case interrupted(InterruptionID, resumeAfter: Bool)

    var phase: Phase {
      switch self {
      case .running: return .running
      case .paused: return .paused
      case .interrupted: return .interrupted
      }
    }
  }

  private final class Run {
    let id = RunID()
    let paragraphIndices: [Int]
    var offset = 0
    var inFlight = false
    var mode = Mode.running

    init(paragraphIndices: [Int]) {
      self.paragraphIndices = paragraphIndices
    }

    func checkpoint(phase: Phase) -> Checkpoint {
      Checkpoint(
        runID: id,
        itemOrdinal: offset,
        paragraphIndex: offset == paragraphIndices.count ? nil : paragraphIndices[offset],
        phase: phase
      )
    }
  }

  private let driver: any NarrationQueueDriver
  private var run: Run?
  private var terminal: Checkpoint?
  private var needsCancel = false
  private var driving = false

  public var checkpoint: Checkpoint? {
    guard let run else { return terminal }
    return run.checkpoint(phase: run.mode.phase)
  }

  public init(driver: any NarrationQueueDriver) {
    self.driver = driver
  }

  public func replace(paragraphIndices: [Int]) {
    invalidate()
    if !paragraphIndices.isEmpty {
      run = Run(paragraphIndices: paragraphIndices)
    }
    drive()
  }

  public func cancel() {
    invalidate()
    drive()
  }

  public func cancel(for runID: RunID) {
    guard let run, run.id === runID else { return }
    cancel()
  }

  public func pause(for runID: RunID) {
    guard let run, run.id === runID else { return }
    switch run.mode {
    case .running, .paused:
      run.mode = .paused
    case .interrupted(let interruption, _):
      run.mode = .interrupted(interruption, resumeAfter: false)
    }
  }

  public func resume(for runID: RunID) {
    guard let run, run.id === runID, case .paused = run.mode else { return }
    run.mode = .running
    drive()
  }

  public func routeLost(for runID: RunID) {
    pause(for: runID)
  }

  public func beginInterruption(for runID: RunID) -> InterruptionID? {
    guard let run, run.id === runID else { return nil }
    if case .interrupted(let interruption, _) = run.mode { return interruption }
    let interruption = InterruptionID()
    run.mode = .interrupted(interruption, resumeAfter: run.mode.phase == .running)
    return interruption
  }

  public func endInterruption(_ interruption: InterruptionID, shouldResume: Bool) {
    guard let run, case .interrupted(let current, let resumeAfter) = run.mode,
      current === interruption
    else { return }
    run.mode = shouldResume && resumeAfter ? .running : .paused
    drive()
  }

  private func invalidate() {
    guard let run else { return }
    terminal = run.checkpoint(phase: .cancelled)
    needsCancel = needsCancel || run.inFlight
    self.run = nil
  }

  private func drive() {
    guard !driving else { return }
    driving = true
    defer { driving = false }

    while true {
      if needsCancel {
        needsCancel = false
        driver.cancel()
        continue
      }
      guard let run, case .running = run.mode, !run.inFlight else { return }
      let offset = run.offset
      run.inFlight = true
      driver.start(paragraphIndex: run.paragraphIndices[offset]) { [weak self, weak run] in
        guard let self, let run, self.run === run, run.offset == offset else { return }
        run.inFlight = false
        run.offset += 1
        if run.offset == run.paragraphIndices.count {
          self.terminal = run.checkpoint(phase: .completed)
          self.run = nil
        }
        self.drive()
      }
    }
  }
}
