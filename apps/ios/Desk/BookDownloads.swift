import Foundation
import Observation

@MainActor @Observable final class BookDownloads {
  static let shared = BookDownloads()

  struct Job {
    let id = UUID()
    let owner: String
    var units: [Int]
    var done = 0
    var running = true
    var skipped = Set<Int>()
    var failure: String?
    var current: Int? { running && units.indices.contains(done) ? units[done] : nil }
    var waiting: Set<Int> { running ? Set(units.dropFirst(done)) : [] }
  }

  private(set) var jobs: [String: Job] = [:]
  @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]

  func start(
    _ book: String, units: [Int], owner: String, signedIn: @escaping @MainActor () -> String?,
    read: @escaping @MainActor (Int) async throws -> Void
  ) {
    guard !units.isEmpty else { return }
    if var job = jobs[book], job.running, job.owner == owner {
      let queued = job.units
      job.units += units.filter { !queued.contains($0) }
      jobs[book] = job
      return
    }
    tasks[book]?.cancel()
    let job = Job(owner: owner, units: units)
    jobs[book] = job
    tasks[book] = Task { await run(book, id: job.id, signedIn: signedIn, read: read) }
  }

  func cancel(_ book: String) {
    tasks[book]?.cancel()
    tasks[book] = nil
    jobs[book] = nil
  }

  func wait(for book: String) async { await tasks[book]?.value }

  private func run(
    _ book: String, id: UUID, signedIn: @MainActor () -> String?,
    read: @MainActor (Int) async throws -> Void
  ) async {
    while let job = jobs[book], job.id == id, let unit = job.current {
      let reader = signedIn()
      guard reader == job.owner else {
        if reader == nil {
          stop(
            book,
            "The download stopped because your account isn’t connected. Reconnect and try again.")
        } else {
          jobs[book] = nil
        }
        return
      }
      var readable = true
      do {
        try await read(unit)
      } catch {
        guard jobs[book]?.id == id else { return }
        switch error {
        case ReaderError.empty, ReaderError.licensed: readable = false
        default:
          stop(book, error.localizedDescription)
          return
        }
      }
      guard jobs[book]?.id == id else { return }
      if !readable { jobs[book]?.skipped.insert(unit) }
      jobs[book]?.done += 1
    }
    guard let job = jobs[book], job.id == id else { return }
    if job.skipped.isEmpty { jobs[book] = nil } else { jobs[book]?.running = false }
  }

  private func stop(_ book: String, _ message: String) {
    jobs[book]?.failure = message
    jobs[book]?.running = false
  }
}
