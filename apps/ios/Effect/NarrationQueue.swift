import Foundation

@MainActor
public protocol NarrationQueueDriver: AnyObject {
  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void)
  func cancel()
}

@MainActor
public final class NarrationQueue {
  private final class Run {
    let paragraphIndices: [Int]
    var offset = 0

    init(paragraphIndices: [Int]) {
      self.paragraphIndices = paragraphIndices
    }
  }

  private let driver: any NarrationQueueDriver
  private var run: Run?
  private var starting = false

  public init(driver: any NarrationQueueDriver) {
    self.driver = driver
  }

  public func replace(paragraphIndices: [Int]) {
    cancel()
    guard !paragraphIndices.isEmpty else { return }
    run = Run(paragraphIndices: paragraphIndices)
    startNext()
  }

  public func cancel() {
    guard run != nil else { return }
    run = nil
    driver.cancel()
  }

  private func startNext() {
    guard !starting else { return }
    starting = true
    defer { starting = false }

    while let run {
      let offset = run.offset
      driver.start(paragraphIndex: run.paragraphIndices[offset]) { [weak self, weak run] in
        guard let self, let run, self.run === run, run.offset == offset else { return }
        run.offset += 1
        if run.offset == run.paragraphIndices.count {
          self.run = nil
        }
        self.startNext()
      }
      if self.run === run && run.offset == offset { return }
    }
  }
}
