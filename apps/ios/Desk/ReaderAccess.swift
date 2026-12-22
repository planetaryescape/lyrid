import Foundation
import Observation

@MainActor @Observable final class ReaderAccess {
  struct Person: Decodable, Equatable, Identifiable {
    let _id: String
    let email: String
    var name: String?
    let status: String
    let deleting: Bool
    let createdAt: Double

    var id: String { _id }
    var active: Bool { status == "active" }
    var title: String { name.flatMap { $0.trimmed.isEmpty ? nil : $0 } ?? email }
    var detail: String {
      let state = deleting ? "Deleting their account" : active ? "Active" : "Disabled"
      return "\(state) · joined \(ReaderAccess.day(createdAt))"
    }
  }

  private(set) var people = [Person]()
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var forbidden = false
  private(set) var busy = false
  var problem: String?

  nonisolated static func day(_ time: Double) -> String {
    Date(timeIntervalSince1970: time / 1000).formatted(date: .abbreviated, time: .omitted)
  }

  func load(_ account: AccountReader) async {
    guard let owner = account.owner else { return }
    do {
      let people: [Person] = try await account.query("readers:list")
      guard account.owner == owner, !Task.isCancelled else { return }
      self.people = people
      loaded = true
      failure = nil
      forbidden = false
    } catch {
      guard account.owner == owner, !Task.isCancelled else { return }
      forbidden = error is Refusal
      failure =
        forbidden
        ? "Only the owner can manage readers." : error.blocking("Couldn’t load your readers.")
    }
  }

  func follow(_ account: AccountReader, pause: Duration = .seconds(20)) async {
    while !Task.isCancelled, account.owner != nil, !forbidden {
      if !busy { await load(account) }
      try? await Task.sleep(for: pause)
    }
  }

  func allow(_ allowed: Bool, _ person: Person, _ account: AccountReader) async {
    await run("Couldn’t change this reader’s access. Try again.", account) {
      try await account.send(
        "readers:setStatus",
        ["readerId": person._id, "status": allowed ? "active" : "disabled"])
    }
  }

  private func run(
    _ fallback: String, _ account: AccountReader, _ work: () async throws -> Void
  ) async {
    guard !busy, let owner = account.owner else { return }
    busy = true
    problem = nil
    defer { busy = false }
    do { try await work() } catch {
      guard account.owner == owner else { return }
      problem = (error as? Refusal)?.reason ?? fallback
    }
    await load(account)
  }
}
