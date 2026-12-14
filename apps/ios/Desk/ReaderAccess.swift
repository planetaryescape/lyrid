import Foundation
import Observation

@MainActor @Observable final class ReaderAccess {
  struct Request: Decodable, Equatable, Identifiable {
    let _id: String
    let email: String
    let name: String
    var note: String?
    let status: String
    let createdAt: Double
    var decidedAt: Double?

    var id: String { _id }
    var decision: String {
      "\(email) · \(status)" + (decidedAt.map { " " + ReaderAccess.day($0) } ?? "")
    }
  }

  struct Invite: Decodable, Equatable, Identifiable {
    let _id: String
    let email: String
    let expiresAt: Double

    var id: String { _id }
    func detail(now: Date = .now) -> String {
      (expiresAt <= now.timeIntervalSince1970 * 1000 ? "Expired " : "Expires ")
        + ReaderAccess.day(expiresAt)
    }
  }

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

  struct Link: Decodable, Equatable {
    let url: URL
    let email: String
  }

  private struct Requests: Decodable {
    let pending: [Request]
    let recent: [Request]
  }

  private(set) var pending = [Request]()
  private(set) var recent = [Request]()
  private(set) var invites = [Invite]()
  private(set) var people = [Person]()
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var forbidden = false
  private(set) var busy = false
  var link: Link?
  var problem: String?

  nonisolated static func day(_ time: Double) -> String {
    Date(timeIntervalSince1970: time / 1000).formatted(date: .abbreviated, time: .omitted)
  }

  func load(_ account: AccountReader) async {
    guard let owner = account.owner else { return }
    do {
      async let asked: Requests = account.query("waitlist:listRequests")
      async let open: [Invite] = account.query("waitlist:listInvites")
      async let readers: [Person] = account.query("readers:list")
      let (requests, invites, people) = try await (asked, open, readers)
      guard account.owner == owner, !Task.isCancelled else { return }
      pending = requests.pending
      recent = requests.recent
      self.invites = invites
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

  func approve(_ request: Request, _ account: AccountReader) async {
    await run("Couldn’t approve this request. Try again.", account) {
      self.link = try await account.invoke(
        "action", "waitlist:approve", ["requestId": request._id])
    }
  }

  func decline(_ request: Request, _ account: AccountReader) async {
    await run("Couldn’t decline this request. Try again.", account) {
      try await account.send("waitlist:decline", ["requestId": request._id])
    }
  }

  func revoke(_ invite: Invite, _ account: AccountReader) async {
    await run("Couldn’t revoke this invite. Try again.", account) {
      try await account.send("waitlist:revokeInvite", ["inviteId": invite._id])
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
