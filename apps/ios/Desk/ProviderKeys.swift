import SwiftUI

@MainActor @Observable final class ProviderKeyring {
  struct Saved: Decodable, Equatable {
    let provider: String
    let last4: String
  }

  struct Provider: Identifiable {
    let id: String
    let name: String
    let hint: String
    let keys: URL
  }

  static let providers = [
    Provider(
      id: "openrouter", name: "OpenRouter", hint: "Many models through one key, and search.",
      keys: URL(string: "https://openrouter.ai/settings/keys")!),
    Provider(
      id: "openai", name: "OpenAI", hint: "GPT models and search.",
      keys: URL(string: "https://platform.openai.com/api-keys")!),
    Provider(
      id: "anthropic", name: "Anthropic", hint: "Claude models.",
      keys: URL(string: "https://console.anthropic.com/settings/keys")!),
  ]

  private(set) var saved = [Saved]()
  private(set) var loaded = false
  private(set) var failed = false
  private(set) var busy: String?
  private(set) var problem: (provider: String, text: String)?

  func ending(_ provider: String) -> String? {
    saved.first { $0.provider == provider }?.last4
  }

  func load(_ account: AccountReader) async {
    failed = false
    do {
      saved = try await account.query("providerCredentials:list")
      loaded = true
    } catch { if !Task.isCancelled { failed = true } }
  }

  func save(_ key: String, for provider: Provider, _ account: AccountReader) async -> Bool {
    await run(provider, "Couldn’t save this key. Check your connection and try again.") {
      let made: Saved = try await account.invoke(
        "action", "providerCredentials:save", ["provider": provider.id, "apiKey": key])
      saved.removeAll { $0.provider == made.provider }
      saved.append(made)
    }
  }

  func remove(_ provider: Provider, _ account: AccountReader) async -> Bool {
    await run(provider, "Couldn’t remove this key. Try again.") {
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
  @State private var removing: ProviderKeyring.Provider?
  let changed: () async -> Void

  var body: some View {
    PaperForm {
      if keyring.loaded {
        ForEach(ProviderKeyring.providers) { provider in row(provider) }
        if let progress = catchUp.progress {
          Section {
            Text(progress.line).font(.subheadline).foregroundStyle(DeskColor.pencil)
          }
        }
      } else if keyring.failed {
        Section {
          Problem("Couldn’t load your keys.")
          Button("Try again") { Task { await keyring.load(account) } }
        }
      } else {
        ProgressView("Loading your keys…")
      }
      Section {
        Text(
          "Keys are encrypted and never shown again. Without an OpenAI or OpenRouter key, search finds exact words only."
        ).font(.footnote).foregroundStyle(DeskColor.pencil)
      }
    }
    .navigationTitle("AI provider keys")
    .task { await keyring.load(account) }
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
        LabeledContent("Connected", value: "Key ending \(ending)")
        Button("Remove key", role: .destructive) { removing = provider }
      } else {
        SecureField(
          "\(provider.name) API key", text: draft(provider),
          prompt: .quiet("\(provider.name) API key")
        ).plainInput()
          .onSubmit { save(provider) }
        Button(keyring.busy == provider.id ? "Checking…" : "Save key") { save(provider) }
          .disabled(draft(provider).wrappedValue.trimmed.isEmpty)
        Link("Get a key", destination: provider.keys)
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
    guard !key.isEmpty else { return }
    Task {
      guard await keyring.save(key, for: provider, account) else { return }
      drafts[provider.id] = nil
      await changed()
    }
  }
}
