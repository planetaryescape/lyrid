import Foundation
import Observation

extension PlanFailure: PlainError {}

@Observable @MainActor final class PlanSession {
  static let usage = URL(string: "https://chatgpt.com/settings/usage")!
  private(set) var state = PlanState()
  private(set) var models = [PlanModel]()
  private(set) var locked = false
  private(set) var changing = false
  private(set) var reader: String?
  private(set) var generation = UUID()
  private let client: PlanClient
  private var vault: PlanVault
  @ObservationIgnored private var expires = Date.distantPast
  private struct Registration: Hashable {
    let reader: String?
    let id: String
  }
  @ObservationIgnored private var renewals = [Registration: Task<PlanProfile, Error>]()
  @ObservationIgnored private var calls = [UUID: Task<String, Error>]()

  var active: PlanProfile? { state.active }
  var inUse: Bool { locked || state.selected != nil }
  var preparing: Bool { active?.status == .ready && active?.prepare == true }

  init(client: PlanClient = PlanClient(), reader: String? = nil) {
    self.client = client
    self.reader = reader
    vault = PlanVault(reader: reader)
    reload()
  }

  func use(_ owner: String?) {
    guard owner != reader || locked else { return }
    stop()
    reader = owner
    changing = false
    vault = PlanVault(reader: owner)
    reload()
  }

  func reload() {
    do {
      state = try vault.read()
      locked = false
    } catch {
      state = PlanState()
      locked = true
    }
  }

  func stop() {
    generation = UUID()
    for task in calls.values { task.cancel() }
    calls.removeAll()
    expires = .distantPast
    models = []
  }

  private func save(_ update: (inout PlanState) -> Void) throws {
    guard !locked else { throw PlanFailure.keychain }
    var next = state
    update(&next)
    do { try vault.write(next) } catch {
      locked = true
      stop()
      throw PlanFailure.keychain
    }
    state = next
  }

  func select(_ id: String?) throws {
    guard !changing, id == nil || state.profiles.contains(where: { $0.id == id }) else {
      throw PlanFailure.invalid
    }
    guard id != state.selected else { return }
    stop()
    try save { $0.selected = id }
  }

  func edit(_ work: (inout PlanProfile) -> Void) throws {
    guard var profile = active, !changing else { throw PlanFailure.invalid }
    work(&profile)
    try save { $0.put(profile) }
  }

  func connect(
    redirect: URL, previous: PlanProfile?, session: UUID, authenticate: (URL) async throws -> URL
  ) async throws -> Bool {
    try current(session)
    let host = try PlanVault.host()
    var issued: String?
    for attempt in 0...1 {
      let request = try PlanAuthorization(
        host: host, redirect: redirect, previous: previous, issued: issued)
      let answer = try await authenticate(request.start())
      try current(session)
      let fields = try request.exchange(answer)
      do {
        let profile = try await client.profile(
          fields: fields, previous: previous, nonce: request.nonce)
        try current(session)
        return try accept(profile)
      } catch PlanFailure.expiredCode where attempt == 0 {
        try current(session)
        issued = fields["client_id"]
      }
    }
    throw PlanFailure.expiredCode
  }

  private func accept(_ profile: PlanProfile) throws -> Bool {
    if let prior = state.profiles.first(where: { $0.id == profile.id }),
      prior.subject != profile.subject
    {
      throw PlanFailure.accountChanged
    }
    let welcome = !state.welcomed && profile.status == .ready
    stop()
    try save {
      $0.put(profile)
      $0.selected = profile.id
      $0.welcomed = $0.welcomed || welcome
    }
    return welcome
  }

  func disconnect(remove: Bool) async throws -> Bool {
    guard var profile = active, !changing else { throw PlanFailure.invalid }
    changing = true
    let pending = renewals[Registration(reader: reader, id: profile.id)]
    if let replacement = try? await pending?.value, profile.id == replacement.id {
      profile = replacement
    }
    guard profile.id == active?.id, changing else { throw CancellationError() }
    stop()
    let session = generation
    defer { if session == generation { changing = false } }
    let confirmed = await client.revoke(profile)
    guard session == generation else { throw CancellationError() }
    profile.credentials = nil
    profile.prepare = false
    profile.status = .signedOut
    try save { next in
      if remove { next.profiles.removeAll { $0.id == profile.id } } else { next.put(profile) }
      next.selected = nil
    }
    return confirmed
  }

  func erase(reader id: String) async throws -> Bool {
    let box = PlanVault(reader: id)
    let pending = renewals.filter { $0.key.reader == id }
    if reader == id {
      stop()
      state = PlanState()
    }
    for renewal in pending.values { _ = await renewal.result }
    let saved = try box.read()
    try box.remove()
    if reader == id { state = PlanState() }
    var confirmed = true
    for profile in saved.profiles where profile.credentials != nil {
      if await !client.revoke(profile) { confirmed = false }
    }
    return confirmed
  }

  private func current(_ session: UUID) throws {
    try Task.checkCancellation()
    guard session == generation, !changing else { throw CancellationError() }
    guard !locked else { throw PlanFailure.keychain }
  }

  private func ready(_ session: UUID, force: Bool = false) async throws -> String {
    try current(session)
    guard let profile = active else { throw PlanFailure.reconnect }
    if let issue = profile.status.issue { throw issue }
    guard let credentials = profile.credentials,
      credentials.scopes.contains(PlanAuthorization.grant)
    else { throw PlanFailure.permission }
    let key = Registration(reader: reader, id: profile.id)
    let task: Task<PlanProfile, Error>
    if let pending = renewals[key] {
      task = pending
    } else {
      if !force && credentials.expires.timeIntervalSinceNow > 90 { return credentials.access }
      task = Task { [client] in
        defer { self.renewals[key] = nil }
        let renewed = try await client.refresh(profile)
        return try self.store(renewed, replacing: profile, in: key)
      }
      renewals[key] = task
    }
    let renewed = try await task.value
    try current(session)
    if let issue = renewed.status.issue { throw issue }
    guard let access = renewed.credentials?.access else { throw PlanFailure.reconnect }
    return access
  }

  private func store(_ renewed: PlanProfile, replacing prior: PlanProfile, in key: Registration)
    throws -> PlanProfile
  {
    let box = PlanVault(reader: key.reader)
    do {
      var saved = try box.read()
      guard let existing = saved.profiles.first(where: { $0.id == key.id }),
        let current = existing.credentials, current.refresh == prior.credentials?.refresh,
        current.access == prior.credentials?.access, existing.subject == renewed.subject
      else { throw CancellationError() }
      var next = renewed
      next.preferred = existing.preferred
      next.prepare = next.status == .ready && existing.prepare
      if existing.status != .ready { next.status = existing.status }
      saved.put(next)
      try box.write(saved)
      if reader == key.reader {
        state = saved
        if state.selected == key.id { expires = .distantPast }
      }
      return next
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      if reader == key.reader {
        locked = true
        stop()
      }
      throw PlanFailure.keychain
    }
  }

  private func list(_ access: String, _ session: UUID) async throws -> [PlanModel] {
    if expires > .now, !models.isEmpty { return models }
    let available = try await client.catalog(access)
    try current(session)
    guard !available.isEmpty else { throw PlanFailure.unavailable }
    models = available
    expires = Date.now.addingTimeInterval(300)
    return available
  }

  private func pause(_ error: Error, _ session: UUID) throws {
    try current(session)
    guard let failure = error as? PlanFailure, var profile = active else { return }
    switch failure {
    case .limit: profile.status = .limit
    case .ineligible: profile.status = .ineligible
    case .permission: profile.status = .permission
    case .configuration: profile.status = .configuration
    case .invalid, .accountChanged, .reconnect:
      profile.status = .reconnect
      profile.credentials = nil
      profile.prepare = false
    default: return
    }
    if profile.status != active?.status {
      try save { $0.put(profile) }
      expires = .distantPast
      models = []
    }
  }

  private func renewedAccess(after access: String, session: UUID) async throws -> String {
    try current(session)
    if let token = active?.credentials?.access, token != access { return token }
    return try await ready(session, force: true)
  }

  func loadModels() async throws {
    let session = generation
    do {
      let access = try await ready(session)
      do {
        _ = try await list(access, session)
      } catch let failure as PlanFailure where failure == .reconnect || failure == .verifyAccess {
        let renewed = try await renewedAccess(after: access, session: session)
        _ = try await list(renewed, session)
      }
    } catch {
      try pause(error, session)
      throw error
    }
  }

  func answer(
    instructions: String, input: String,
    delta: @escaping @MainActor @Sendable (String, PlanModel) -> Void = { _, _ in }
  ) async throws -> String {
    let session = generation
    try current(session)
    let id = UUID()
    let task = Task {
      do {
        var access = try await ready(session)
        for round in 0...1 {
          do {
            let available = try await list(access, session)
            let choices = PlanModel.choices(available, preferred: active?.preferred)
            for model in choices.prefix(3) {
              try current(session)
              if let issue = active?.status.issue { throw issue }
              do {
                let answer = try await client.stream(
                  model, access: access,
                  instructions: instructions + "\n" + AnswerSafety.instructions,
                  input: input
                ) { fragment, model in
                  try self.current(session)
                  delta(fragment, model)
                }
                try current(session)
                try AnswerSafety.checkReply(answer)
                return answer
              } catch PlanFailure.model {
                try current(session)
                expires = .distantPast
                models.removeAll { $0.id == model.id }
              } catch PlanFailure.temporary {
                try await Task.sleep(for: .milliseconds(600))
              }
            }
            throw PlanFailure.temporary
          } catch let failure as PlanFailure
            where round == 0 && (failure == .reconnect || failure == .verifyAccess)
          {
            access = try await renewedAccess(after: access, session: session)
          }
        }
        throw PlanFailure.reconnect
      } catch {
        try pause(error, session)
        throw error
      }
    }
    calls[id] = task
    defer { calls[id] = nil }
    return try await withTaskCancellationHandler {
      try await task.value
    } onCancel: {
      task.cancel()
    }
  }
}
