import Foundation

@MainActor
public protocol NarrationQueueDriver: AnyObject {
  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void)
  func cancel()
}

@MainActor
public protocol NarrationQueueTransportDriver: NarrationQueueDriver {
  func pause() -> NarrationQueue.TransportState
  func resume() -> NarrationQueue.TransportState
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

  public enum TransportState: Equatable {
    case unconfirmed
    case unsupported
    case running
    case paused
  }

  public struct Checkpoint {
    public let runID: RunID
    public let itemOrdinal: Int
    public let paragraphIndex: Int?
    public let phase: Phase
    public let transportState: TransportState?
  }

  private enum Control {
    case pause
    case resume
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
    var mode = Mode.running
    var lastControl: Control? = .resume
    var transportState: TransportState?

    init(paragraphIndices: [Int]) {
      self.paragraphIndices = paragraphIndices
    }

    func checkpoint(phase: Phase) -> Checkpoint {
      Checkpoint(
        runID: id,
        itemOrdinal: offset,
        paragraphIndex: offset == paragraphIndices.count ? nil : paragraphIndices[offset],
        phase: phase,
        transportState: phase == .cancelled ? nil : transportState
      )
    }
  }

  private let driver: any NarrationQueueDriver
  private let transportDriver: (any NarrationQueueTransportDriver)?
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
    transportDriver = driver as? any NarrationQueueTransportDriver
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
    drive(retrying: .pause)
  }

  public func resume(for runID: RunID) {
    guard let run, run.id === runID else { return }
    switch run.mode {
    case .running, .paused:
      run.mode = .running
    case .interrupted:
      return
    }
    drive(retrying: .resume)
  }

  public func routeLost(for runID: RunID) {
    pause(for: runID)
  }

  public func beginInterruption(for runID: RunID) -> InterruptionID? {
    guard let run, run.id === runID else { return nil }
    if case .interrupted(let interruption, _) = run.mode { return interruption }
    let interruption = InterruptionID()
    run.mode = .interrupted(interruption, resumeAfter: run.mode.phase == .running)
    drive()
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
    needsCancel = needsCancel || run.transportState != nil
    self.run = nil
  }

  private func drive(retrying control: Control? = nil) {
    guard !driving else { return }
    switch (control, run?.transportState) {
    case (.resume, .paused), (.pause, .running):
      run?.lastControl = nil
    default:
      break
    }
    driving = true
    defer { driving = false }

    while true {
      if needsCancel {
        needsCancel = false
        driver.cancel()
        continue
      }
      guard let run else { return }
      if run.transportState != nil {
        let control: Control = run.mode.phase == .running ? .resume : .pause
        guard run.lastControl != control else { return }
        run.lastControl = control
        let offset = run.offset
        let state: TransportState
        switch control {
        case .pause:
          state = transportDriver?.pause() ?? .unsupported
        case .resume:
          state = transportDriver?.resume() ?? .unsupported
        }
        if self.run === run && run.offset == offset {
          run.transportState = state
        }
        continue
      }
      guard case .running = run.mode else { return }
      let offset = run.offset
      run.lastControl = .resume
      run.transportState = transportDriver == nil ? .unsupported : .unconfirmed
      driver.start(paragraphIndex: run.paragraphIndices[offset]) { [weak self, weak run] in
        guard let self, let run, self.run === run, run.offset == offset else { return }
        run.transportState = nil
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
