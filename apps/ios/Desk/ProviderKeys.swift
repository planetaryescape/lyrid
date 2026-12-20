import SwiftUI

@MainActor @Observable final class ProviderKeyring {
  struct Saved: Decodable, Equatable {
    let provider: String
    let last4: String
    var needsPermission: Bool?
    var updatedAt: Double?
  }

  struct Capabilities: Decodable {
    let unavailable: [String]?
  }

  struct Provider: Identifiable {
    let id: String
    let name: String
    let hint: String
    var disclosure: String {
      let search = id == "anthropic" ? "" : " It can also index your library for search."
      let voice =
        id == "openrouter" ? " If you choose an account voice, it receives text for speech." : ""
      let relay =
        id == "openrouter"
        ? " OpenRouter forwards requests to the services that run your chosen models." : ""
      return
        "Marginalia stores your key encrypted. \(name) can receive articles, books, questions and notes for answers and automatic margin notes.\(search)\(voice)\(relay) This can use paid credit, even when the app is closed. Remove the key to stop future requests."
    }
  }

  static let providers = [
    Provider(id: "openrouter", name: "OpenRouter", hint: "Reading, search and speech."),
    Provider(id: "openai", name: "OpenAI", hint: "Reading and search."),
    Provider(id: "anthropic", name: "Anthropic", hint: "Reading and margin notes."),
  ]

  private var loadedFor: String?
  private(set) var unavailable = Set<String>()
  private(set) var saved = [Saved]()
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var busy: String?
  private(set) var problem: (provider: String, text: String)?

  func ending(_ provider: String) -> String? {
    saved.first { $0.provider == provider }?.last4
  }

  func load(_ account: AccountReader) async {
    failure = nil
    loaded = false
    loadedFor = nil
    saved = []
    unavailable = []
    problem = nil
    guard let owner = account.owner else { return }
    do {
      async let rows: [Saved] = account.query("providerCredentials:list")
      async let access: Capabilities = account.query("providerCredentials:capabilities")
      let (keys, permissions) = try await (rows, access)
      guard !Task.isCancelled, account.owner == owner else { return }
      saved = keys
      unavailable = Set(permissions.unavailable ?? [])
      loadedFor = owner
      loaded = true
    } catch {
      if !Task.isCancelled, owner == account.owner {
        failure = error.blocking("Couldn’t load your keys.")
      }
    }
  }

  func save(_ key: String, for provider: Provider, _ account: AccountReader) async -> Bool {
    guard loaded, loadedFor == account.owner, !unavailable.contains(provider.id),
      !key.trimmed.isEmpty
    else { return false }
    return await run(provider, "Couldn’t save this key. Check your connection and try again.") {
      let made: Saved = try await account.invoke(
        "action", "providerCredentials:save",
        ["provider": provider.id, "apiKey": key, "allowProcessing": true])
      saved.removeAll { $0.provider == made.provider }
      saved.append(made)
    }
  }

  func allow(_ provider: Provider, _ account: AccountReader) async -> Bool {
    guard loaded, loadedFor == account.owner, !unavailable.contains(provider.id),
      let index = saved.firstIndex(where: {
        $0.provider == provider.id && $0.needsPermission == true
      }),
      let updatedAt = saved[index].updatedAt
    else { return false }
    return await run(provider, "Couldn’t connect this key. Try again.") {
      try await account.send(
        "providerCredentials:allowSaved",
        [
          "provider": provider.id, "updatedAt": updatedAt, "allowProcessing": true,
        ])
      if let current = saved.firstIndex(where: {
        $0.provider == provider.id && $0.updatedAt == updatedAt
      }) {
        saved[current].needsPermission = nil
      }
    }
  }

  func remove(_ provider: Provider, _ account: AccountReader) async -> Bool {
    guard loaded, loadedFor == account.owner, ending(provider.id) != nil else { return false }
    return await run(provider, "Couldn’t remove this key. Try again.") {
      try await account.send("providerCredentials:remove", ["provider": provider.id])
      saved.removeAll { $0.provider == provider.id }
    }
  }

  private func run(_ provider: Provider, _ failure: String, _ work: () async throws -> Void) async
    -> Bool
  {
    guard busy == nil else { return false }
    busy = provider.id
    problem = nil
    defer { busy = nil }
    do {
      try await work()
      return true
    } catch {
      problem = (provider.id, (error as? Refusal)?.reason ?? failure)
      return false
    }
  }
}

struct ProviderKeys: View {
  @Environment(AccountReader.self) private var account
  @State private var keyring = ProviderKeyring()
  @State private var catchUp = CatchUpWatch()
  @State private var drafts = [String: String]()
  @State private var connecting: ProviderKeyring.Provider?
  @State private var removing: ProviderKeyring.Provider?
  let changed: () async -> Void

  var body: some View {
    PaperForm {
      if keyring.loaded {
        let choices = ProviderKeyring.providers.filter {
          !keyring.unavailable.contains($0.id) || keyring.ending($0.id) != nil
        }
        if choices.isEmpty {
          Text(
            "This account can’t connect additional services. You can still use device voices and search for exact words."
          )
        }
        ForEach(choices) { provider in row(provider) }
        if let progress = catchUp.progress {
          Section {
            Text(progress.line).font(.subheadline).foregroundStyle(DeskColor.pencil)
          }
        }
      } else if let failure = keyring.failure {
        Section { RetryRow(message: failure) { Task { await keyring.load(account) } } }
      } else {
        ProgressView("Loading your keys…")
      }
      if keyring.loaded,
        ProviderKeyring.providers.contains(where: { !keyring.unavailable.contains($0.id) })
      {
        Section {
          Text(
            "Marginalia encrypts your keys in your account. You can remove them here at any time."
          )
          .font(.footnote).foregroundStyle(DeskColor.pencil)
        }
      }
    }
    .navigationTitle("Reading services")
    .task(id: account.owner) {
      drafts.removeAll()
      connecting = nil
      removing = nil
      await keyring.load(account)
    }
    .question(
      "Allow \(connecting?.name ?? "this service") to use reading data?",
      isPresented: Binding(get: { connecting != nil }, set: { if !$0 { connecting = nil } }),
      presenting: connecting
    ) { provider in
      Button("Allow and connect") { save(provider) }
      Button("Cancel", role: .cancel) {}
    } message: { provider in
      Text(provider.disclosure)
    }
    .task(id: keyring.saved) { await catchUp.follow(account) }
    .question(
      "Remove your \(removing?.name ?? "") key?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      presenting: removing
    ) { provider in
      Button("Remove", role: .destructive) {
        Task { if await keyring.remove(provider, account) { await changed() } }
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Features that need it stop until you add a key again.")
    }
  }

  private func row(_ provider: ProviderKeyring.Provider) -> some View {
    Section {
      if let ending = keyring.ending(provider.id) {
        let blocked = keyring.unavailable.contains(provider.id)
        let paused = keyring.saved.first { $0.provider == provider.id }?.needsPermission == true
        LabeledContent(
          blocked ? "Unavailable" : paused ? "Paused" : "Connected", value: "Key ending \(ending)")
        if paused && !blocked {
          Button("Review access") { connecting = provider }
        }
        Button("Remove key", role: .destructive) { removing = provider }
          .foregroundStyle(DeskColor.loud)
      } else {
        SecureField(
          "\(provider.name) API key", text: draft(provider),
          prompt: .quiet("\(provider.name) API key")
        ).plainInput()
          .onSubmit { if !draft(provider).wrappedValue.trimmed.isEmpty { connecting = provider } }
        Button(keyring.busy == provider.id ? "Checking…" : "Connect…") { connecting = provider }
          .disabled(draft(provider).wrappedValue.trimmed.isEmpty)
      }
      if let problem = keyring.problem, problem.provider == provider.id { Problem(problem.text) }
    } header: {
      Text(provider.name)
    } footer: {
      Text(provider.hint).foregroundStyle(DeskColor.muted)
    }.disabled(keyring.busy != nil)
  }

  private func draft(_ provider: ProviderKeyring.Provider) -> Binding<String> {
    Binding(get: { drafts[provider.id] ?? "" }, set: { drafts[provider.id] = $0 })
  }

  private func save(_ provider: ProviderKeyring.Provider) {
    let key = draft(provider).wrappedValue.trimmed
    let existing = keyring.ending(provider.id) != nil
    guard let owner = account.owner, existing || !key.isEmpty else { return }
    Task {
      guard owner == account.owner else { return }
      let success =
        existing
        ? await keyring.allow(provider, account) : await keyring.save(key, for: provider, account)
      guard success, owner == account.owner else { return }
      drafts[provider.id] = nil
      await changed()
    }
  }
}
