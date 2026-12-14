import SwiftUI

struct VoiceCatalogue: Decodable {
  struct Voice: Decodable, Identifiable {
    let id: String
    let name: String
    let character: String
  }
  var selected: String
  let voices: [Voice]
  var current: Voice? { voices.first { $0.id == selected } }
}

struct ModelCatalogue: Decodable {
  struct Model: Decodable, Identifiable {
    let id: String
    let name: String
    let provider: String
  }
  var selected: [String: String?]
  let available: [Model]
  var panels: [Model]?
  var council: Bool { panels?.contains { $0.id == selected["annotations"] ?? nil } == true }

  private static let providers = [
    "openrouter": "OpenRouter", "openai": "OpenAI", "anthropic": "Anthropic",
    "chatgpt": "ChatGPT plan",
  ]

  func short(_ model: Model) -> String {
    available.filter { $0.name == model.name }.count > 1 ? name(model) : model.name
  }

  func name(_ model: Model) -> String {
    guard Set(available.map(\.provider)).count > 1 else { return model.name }
    return "\(model.name) · \(Self.providers[model.provider] ?? model.provider)"
  }
}

enum LegalPage: String, CaseIterable {
  case privacy = "Privacy policy"
  case terms = "Terms of service"

  var address: URL {
    AccountReader.root.appending(path: self == .privacy ? "privacy" : "terms")
  }
}

struct ScripturePreferences: Decodable {
  struct Translation: Decodable {
    let code: String
    let name: String
    let available: Bool
  }
  var enabled: Bool
  var translation: String
  var scope: String
}

struct ReaderIdentity: Decodable, Equatable {
  let email: String
  let name: String
  let isOwner: Bool
}

struct ReaderSettings: View {
  @State private var showingKeys = false
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @AppStorage("singleReader") private var singleReader = ""
  @AppStorage("marginSuggestions") private var suggestions = true
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @State private var stuck: String?
  @State private var voices: VoiceCatalogue?
  @State private var models: ModelCatalogue?
  @State private var scripture: ScripturePreferences?
  @State private var translations = [ScripturePreferences.Translation]()
  @State private var saving = false
  @State private var loading = false
  @State private var failed = false
  @State private var problem: String?
  @State private var disabling = false
  @State private var leaving = false
  @State private var reader: ReaderIdentity?

  var body: some View {
    PaperForm {
      TypePanel()
      Section {
        LabeledContent("Speed, \(Narrator.name(player.rate))") {
          Slider(
            value: Binding(get: { player.rate }, set: { player.rate = Narrator.snapped($0) }),
            in: Narrator.range, step: 0.05
          ) {
            Text("Speed")
          }
          .frame(maxWidth: 190).tint(DeskColor.track)
          .accessibilityValue(Narrator.name(player.rate))
        }
        if let voices {
          NavigationLink {
            VoicePicker(voices) { self.voices?.selected = $0 }
          } label: {
            LabeledContent("Account voice", value: voices.current?.name ?? "Choose")
          }.disabled(saving)
        }
      } header: {
        Text("Listen")
      } footer: {
        Text(
          "Device voice is free and works offline. Your account voice costs about 3 cents an hour, plus a little to prepare each passage. You choose it in an article."
        ).foregroundStyle(DeskColor.muted)
      }
      Section {
        Picker("Answer with", selection: $deviceOnly) {
          Text("Account models").tag(false)
          Text("This device only").tag(true)
        }
        Toggle("Suggest thoughts in the margin", isOn: $suggestions)
        LabeledContent("Apple Intelligence", value: Insights.available ? "Ready" : "Unavailable")
      } header: {
        Text("Ask and Define")
      } footer: {
        Text(
          "Account models receive the passage and your question, and may use provider credit. Margin suggestions also send passages you reach, the paragraphs around them, up to three related notes, and the finished piece for closing questions. If your models can’t answer, this device does. Choose This device only to keep your text here."
        ).foregroundStyle(DeskColor.muted)
      }
      ChatGPTPlanSection(changed: load)
      if let models, !models.available.isEmpty {
        Section("Account models") {
          if !models.council { model("Annotations", role: "annotations", models) }
          model("Quick answers", role: "quick", models)
          model("Deep study", role: "deep", models)
        }.disabled(saving)
        if let panel = models.panels?.first {
          Section {
            Toggle(
              "Council of readers",
              isOn: Binding(
                get: { models.council },
                set: { council(on: $0, panel: panel, models) }))
          } footer: {
            Text(
              "\(panel.name). Each one reads the piece, then one of them checks what they found and writes the margin, the summary and the idea map. It costs several times more than one model."
            ).foregroundStyle(DeskColor.muted)
          }.disabled(saving)
        }
      }
      if let scripture { bible(scripture).disabled(saving) }
      if account.owner != nil {
        if loading { ProgressView("Loading preferences…") }
        if failed, !loading {
          Section {
            RetryRow(message: "Some of your account settings didn’t load. Check your connection.") {
              Task { await load() }
            }
          }
        }
        Section(reader.map { $0.email + ($0.isOwner ? " · Owner" : "") } ?? "Account") {
          NavigationLink("Signing in") { SigningIn() }
          NavigationLink("AI provider keys") { ProviderKeys(changed: load) }
          NavigationLink("Reading sources") { FeedSources() }
          Button("Sign out") { leaving = true }
            .question(
              "Sign out of Marginalia on this device?", isPresented: $leaving
            ) {
              Button("Sign out", role: .destructive, action: signOut)
              Button("Cancel", role: .cancel) {}
            } message: {
              Text("Your account downloads stay here, locked, until you sign in again.")
            }
          if reader?.isOwner == false {
            NavigationLink("Delete my account") { AccountDeletion() }
          }
        }
        if reader?.isOwner == true { OwnerSection() }
      } else {
        Section("Account") {
          if account.away {
            Text("You’re offline. Your account settings need a connection.")
              .foregroundStyle(DeskColor.muted)
            Button("Try again") { account.reconnect() }.buttonStyle(DeskButton())
          } else {
            SignInButton()
          }
        }
      }
      if account.signedIn {
        Section {
          OfflineControls()
        } header: {
          Text("Offline reading")
        } footer: {
          Text(
            "Marginalia keeps your unread articles and unfinished books on this device, with their pictures, highlights and notes. Finished items leave this device. If you turn this off, the automatic copies leave too. Articles you downloaded yourself and unsent changes stay. Licensed Bible editions need a connection."
          ).foregroundStyle(DeskColor.muted)
        }
      }
      FeedbackSection()
      if UIDevice.current.userInterfaceIdiom == .pad {
        Section { Button("Keyboard shortcuts") { showingKeys = true } }
      }
      Section {
        ForEach(LegalPage.allCases, id: \.self) { page in
          NavigationLink(page.rawValue) { LegalText(page: page) }
        }
        LabeledContent(
          "Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—")
      }
    }
    .navigationTitle("Settings").environment(\.inSettings, true)
    .question(
      "You’re still signed in",
      isPresented: Binding(get: { stuck != nil }, set: { if !$0 { stuck = nil } })
    ) {
      Button("Try again", action: signOut)
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(stuck ?? "")
    }
    .task(id: account.owner) { await load() }
    .sheet(isPresented: $showingKeys) { KeySheet() }
    .question(
      "Couldn’t save this setting",
      isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
    ) {
      Button("OK") { problem = nil }
    } message: {
      Text(problem ?? "")
    }
    .question(
      "Turn off Bible reading and stop pending studies?", isPresented: $disabling
    ) {
      Button("Turn off Bible reading", role: .destructive) { setBible("enabled", false) }
      Button("Cancel", role: .cancel) {}
    }
  }

  private func model(_ name: String, role: String, _ catalogue: ModelCatalogue) -> some View {
    let chosen = (catalogue.selected[role] ?? nil) ?? ""
    return Picker(
      selection: Binding<String>(
        get: { chosen },
        set: { value in
          change("userSettings:setModel", ["role": role, "model": value]) {
            models?.selected[role] = value
          }
        })
    ) {
      ForEach(catalogue.available) { model in Text(catalogue.name(model)).tag(model.id) }
    } label: {
      Text(name)
    } currentValueLabel: {
      Text(catalogue.available.first { $0.id == chosen }.map(catalogue.short) ?? "Choose")
    }
  }

  private func council(on: Bool, panel: ModelCatalogue.Model, _ catalogue: ModelCatalogue) {
    if on { singleReader = (catalogue.selected["annotations"] ?? nil) ?? "" }
    let single =
      catalogue.available.first { $0.id == singleReader }?.id ?? catalogue.available[0].id
    let chosen = on ? panel.id : single
    change("userSettings:setModel", ["role": "annotations", "model": chosen]) {
      models?.selected["annotations"] = chosen
    }
  }

  private func bible(_ current: ScripturePreferences) -> some View {
    Section("Bible") {
      Toggle(
        "Bible reading",
        isOn: Binding(
          get: { current.enabled },
          set: { enabled in
            if enabled { setBible("enabled", true) } else { disabling = true }
          }))
      if current.enabled {
        Picker(
          "Look in", selection: Binding(get: { current.scope }, set: { setBible("scope", $0) })
        ) {
          Text("Articles only").tag("articles")
          Text("Articles and Bible").tag("mixed")
          Text("Bible only").tag("bible")
        }
        if !translations.isEmpty {
          Picker(
            "Translation",
            selection: Binding(get: { current.translation }, set: { setBible("translation", $0) })
          ) {
            ForEach(translations, id: \.code) { translation in
              Text(translation.available ? translation.name : "\(translation.name), not available")
                .tag(translation.code).disabled(!translation.available)
            }
          }
        }
      }
    }
  }

  private func setBible(_ key: String, _ value: Any) {
    change("bible:setPreferences", [key: value]) {
      account.preferenceRevision += 1
      await load()
    }
  }

  private func change(
    _ path: String, _ args: [String: Any], apply: @escaping @MainActor () async -> Void
  ) {
    guard let owner = account.owner, !saving else { return }
    saving = true
    Task {
      defer { saving = false }
      do {
        guard owner == account.owner else { return }
        try await account.send(path, args)
        if account.owner == owner { await apply() }
      } catch { problem = (error as? Refusal)?.reason ?? "Check your connection and try again." }
    }
  }

  private func signOut() {
    Task {
      do { try await account.signOut() } catch {
        stuck = "Signing out didn’t go through. Check your connection and try again."
      }
    }
  }

  private func load() async {
    guard account.owner != nil else {
      voices = nil
      models = nil
      scripture = nil
      return
    }
    loading = true
    defer { loading = false }
    async let voice: VoiceCatalogue? = try? account.query("userSettings:getSpeechVoice")
    async let model: ModelCatalogue? = try? account.query("userSettings:getModels")
    async let bible: ScripturePreferences? = try? account.query("bible:preferences")
    let result = await (voice, model, bible)
    guard !Task.isCancelled else { return }
    (voices, models, scripture) = result
    translations = []
    reader = try? await account.query("auth:currentReader")
    failed = voices == nil || models == nil || scripture == nil || reader == nil
    if scripture?.enabled == true {
      do {
        let list: [ScripturePreferences.Translation] = try await account.query("bible:translations")
        if !Task.isCancelled { translations = list }
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}
