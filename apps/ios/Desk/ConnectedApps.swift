import SwiftUI

@MainActor @Observable final class AppTokens {
  struct Token: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let last4: String
    let createdAt: Double
    let lastUsedAt: Double?
    var detail: String {
      let used =
        lastUsedAt.map { "last used " + Self.day($0) } ?? "not used yet"
      return "Ending \(last4) · created \(Self.day(createdAt)) · \(used)"
    }
    private static func day(_ time: Double) -> String {
      Date(timeIntervalSince1970: time / 1000).formatted(date: .abbreviated, time: .omitted)
    }
  }

  struct Created: Decodable, Equatable {
    let id: String
    let token: String
  }

  private(set) var tokens = [Token]()
  private(set) var loaded = false
  private(set) var failed = false
  private(set) var busy = false
  var created: Created?
  var problem: String?

  func load(_ account: AccountReader) async {
    failed = false
    do {
      tokens = try await account.query("apiTokens:list")
      loaded = true
    } catch { if !Task.isCancelled { failed = true } }
  }

  func create(_ name: String, _ account: AccountReader) async -> Bool {
    let done = await run("Couldn’t create a token. Try again.") {
      created = try await account.invoke("action", "apiTokens:create", ["name": name])
    }
    if done { await load(account) }
    return done
  }

  func revoke(_ token: Token, _ account: AccountReader) async {
    _ = await run("Couldn’t revoke that token. Try again.") {
      try await account.send("apiTokens:revoke", ["tokenId": token.id])
      tokens.removeAll { $0.id == token.id }
      if created?.id == token.id { created = nil }
    }
  }

  private func run(_ failure: String, _ work: () async throws -> Void) async -> Bool {
    guard !busy else { return false }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await work()
      return true
    } catch {
      problem = (error as? Refusal)?.reason ?? failure
      return false
    }
  }
}

struct ConnectedApps: View {
  @Environment(AccountReader.self) private var account
  @State private var model = AppTokens()
  @State private var name = ""
  @FocusState private var naming: Bool
  @State private var revoking: AppTokens.Token?

  var body: some View {
    PaperForm {
      if let created = model.created {
        Section {
          Text(created.token).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
          Button("Copy token", systemImage: "doc.on.doc") {
            UIPasteboard.general.string = created.token
          }
          Button("Done") { model.created = nil }
        } header: {
          Text("Copy this now")
        } footer: {
          Text("This token isn’t shown again.").foregroundStyle(DeskColor.muted)
        }
      }
      Section {
        TextField(
          "App name, for example mail on my laptop", text: $name,
          prompt: .quiet("App name, for example mail on my laptop")
        )
        .autocorrectionDisabled().focused($naming).onSubmit(create)
        Button(model.busy ? "Creating…" : "Create token", action: create)
          .disabled(name.trimmed.isEmpty)
        if let problem = model.problem { Problem(problem) }
      } footer: {
        Text(
          "A token lets another app add articles to your library and read your highlights on them. It can’t read anything else or change your account."
        ).foregroundStyle(DeskColor.muted)
      }
      if model.failed {
        Section {
          Problem("Couldn’t load your tokens.")
          Button("Try again") { Task { await model.load(account) } }
        }
      } else if !model.loaded {
        ProgressView("Loading…")
      } else if !model.tokens.isEmpty {
        Section("Your tokens") {
          ForEach(model.tokens) { token in
            HStack {
              VStack(alignment: .leading, spacing: 4) {
                Text(token.name)
                Text(token.detail).font(.footnote).foregroundStyle(DeskColor.pencil)
              }
              Spacer()
              Button("Revoke") { revoking = token }.buttonStyle(.borderless)
                .foregroundStyle(DeskColor.pencil).accessibilityLabel("Revoke \(token.name)")
            }
          }
        }
      }
    }
    .navigationTitle("Sending from other apps")
    .navigationBarTitleDisplayMode(.inline)
    .disabled(model.busy)
    .task { await model.load(account) }
    .question(
      "Revoke the token for \(revoking?.name ?? "this app")?",
      isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }),
      presenting: revoking
    ) { token in
      Button("Revoke", role: .destructive) { Task { await model.revoke(token, account) } }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("That app stops working with your library. Articles it added stay.")
    }
  }

  private func create() {
    let wanted = name.trimmed
    guard !wanted.isEmpty else { return }
    naming = false
    Task { if await model.create(wanted, account) { name = "" } }
  }
}
