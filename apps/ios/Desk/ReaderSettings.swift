import SwiftUI

struct VoiceCatalogue: Decodable {
  struct Voice: Decodable, Identifiable {
    let id: String
    let name: String
    let character: String
    var provider: String?
    var available: Bool?
    var centsPerHour: Double?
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
  var overrides: [String: String]?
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
  @State private var voicePreview = VoicePreview()
  @State private var voices: VoiceCatalogue?
  @State private var models: ModelCatalogue?
  @State private var scripture: ScripturePreferences?
  @State private var translations = [ScripturePreferences.Translation]()
  @State private var saving = false
  @State private var loading = false
  @State private var failed = false
  @State private var problem: String?
  @State private var lastChange: (() -> Void)?
  @State private var disabling = false
  @State private var leaving = false
  @State private var choosingServer = false
  @State private var leavingLocally = false
  @State private var reader: ReaderIdentity?

  var body: some View {
    PaperForm {
      if account.owner != nil, failed {
        Section {
          if loading {
            ProgressView("Loading preferences…")
          } else {
            RetryRow(message: "Some of your account settings didn’t load. Check your connection.") {
              Task { await load() }
            }
          }
        }
      }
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
        DeviceVoicePicker(preview: voicePreview)
        if let voices {
          NavigationLink {
            VoicePicker(voices) { self.voices = $0 }
          } label: {
            LabeledContent(
              "Account voice",
              value: voices.current?.available == false
                ? "Choose" : voices.current?.name ?? "Choose")
          }.disabled(saving)
        }
      } header: {
        Text("Listen")
      } footer: {
        Text(
          "Device voices work offline. An account voice sends text to your chosen service. Listening and preparing text can use provider credit."
        ).foregroundStyle(DeskColor.muted)
      }
      Section {
        Picker("Answer with", selection: $deviceOnly) {
          Text("Online, then on device").tag(false)
          Text("This device only").tag(true)
        }.followsTheme()
        Toggle("Suggest thoughts in the margin", isOn: $suggestions)
      } header: {
        Text("Ask and Define")
      } footer: {
        Text(
          "Online answers use your selected ChatGPT plan or the reading services you connect. Reading services may charge for questions and margin suggestions. Suggestions use nearby passages, up to three related notes and excerpts from a finished piece. Choose This device only to keep these requests here."
        ).foregroundStyle(DeskColor.muted)
      }
      OfflineModelSettings()
      ChatGPTPlanSection()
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
        if loading, !failed { ProgressView("Loading preferences…") }
        if let readerID = account.owner {
          Section {
            Toggle(
              "Count reading time and pages",
              isOn: Binding(
                get: { account.measuring(readerID) },
                set: { account.measure($0, for: readerID) }))
          } footer: {
            Text(
              "For your goals and stats, share time spent reading and which parts of your articles you read on this device with Lyrid. Your place still syncs when this is off. Turning it off stops future counts."
            )
            .foregroundStyle(DeskColor.muted)
          }
        }
        Section(reader.map { $0.email + ($0.isOwner ? " · Owner" : "") } ?? "Account") {
          LabeledContent("Server", value: account.server.origin)
          NavigationLink("Signing in") { SigningIn() }
          NavigationLink("Reading services") { ProviderKeys(changed: load) }
          NavigationLink("Reading sources") { FeedSources() }
          Button("Sign out") { leaving = true }
            .question(
              "Sign out of Lyrid on this device?", isPresented: $leaving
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
          LabeledContent("Server", value: account.server.origin)
          if account.leavingOnDevice {
            ProgressView("Signing out…")
          } else {
            if account.away {
              Text(account.missingBridge ? ServerCheck.missing.reason : "Couldn’t reach your server.")
                .foregroundStyle(DeskColor.muted)
              Button("Try again") { account.reconnect() }.buttonStyle(DeskButton())
            } else {
              SignInButton()
            }
            if account.signedIn {
              Button("Sign out on this device") { leavingLocally = true }
            } else {
              Button(account.server == .hosted ? "Use your own server" : "Change server") {
                choosingServer = true
              }
            }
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
            "Lyrid keeps your unread articles and unfinished books on this device, with their pictures, highlights and notes. Finished items leave this device. If you turn this off, the automatic copies leave too. Articles you downloaded yourself and unsent changes stay. Licensed Bible editions need a connection."
          ).foregroundStyle(DeskColor.muted)
        }
      }
      FeedbackSection()
      if UIDevice.current.userInterfaceIdiom == .pad {
        Section { Button("Keyboard shortcuts") { showingKeys = true } }
      }
      Section {
        Link(ReadingSupport.address, destination: ReadingSupport.email)
          .contextMenu { ReadingSupport.copyAddress }
        NavigationLink("About Lyrid") { AboutLyrid() }
        NavigationLink("Open source licenses") { ReadingLicenses() }
        ForEach(LegalPage.allCases, id: \.self) { page in
          NavigationLink(page.rawValue) { LegalText(page: page) }
        }
        LabeledContent(
          "Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—")
      }
    }
    .navigationTitle("Settings").environment(\.inSettings, true)
    .sheet(isPresented: $choosingServer) { ReaderServerPicker() }
    .question("Sign out on this device?", isPresented: $leavingLocally) {
      Button("Sign out on this device", role: .destructive) {
        Task { await account.leaveOnDevice() }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Your downloads and unsent changes stay locked here until you sign in to the same server and account. Your session on the server may stay active.")
    }
    .question(
      "You’re still signed in",
      isPresented: Binding(get: { stuck != nil }, set: { if !$0 { stuck = nil } })
    ) {
      Button("Try again", action: signOut)
      Button("Sign out on this device") {
        stuck = nil
        leavingLocally = true
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(stuck ?? "")
    }
    .onChange(of: deviceOnly) { _, on in if on { account.plan.stop() } }
    .task(id: account.owner) { await load() }
    .sheet(isPresented: $showingKeys) { KeySheet() }
    .question(
      "Couldn’t save this setting",
      isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
    ) {
      if let retryAction = lastChange {
        Button("Try again") {
          problem = nil
          retryAction()
        }
      }
      if problem?.contains("Sign in") == true {
        SignInButton(title: "Sign in")
      }
      Button("Close", role: .cancel) { problem = nil }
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
    let chosen = catalogue.overrides?[role] ?? ""
    let visible = catalogue.available.first { $0.id == chosen }
    return Picker(
      selection: Binding<String>(
        get: { visible?.id ?? "" },
        set: { value in setModel(value, role: role) })
    ) {
      Text("Automatic").tag("")
      ForEach(catalogue.available) { model in Text(catalogue.name(model)).tag(model.id) }
    } label: {
      Text(name)
    } currentValueLabel: {
      Text(visible.map(catalogue.short) ?? "Automatic")
    }.followsTheme()
  }

  private func setModel(_ chosen: String, role: String) {
    let value: Any = chosen.isEmpty ? NSNull() as Any : chosen
    change("userSettings:setModel", ["role": role, "model": value]) { await load() }
  }

  private func council(on: Bool, panel: ModelCatalogue.Model, _ catalogue: ModelCatalogue) {
    if on { singleReader = catalogue.overrides?["annotations"] ?? "" }
    let single = catalogue.available.first { $0.id == singleReader }?.id ?? ""
    setModel(on ? panel.id : single, role: "annotations")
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
        }.followsTheme()
        if !translations.isEmpty {
          Picker(
            "Translation",
            selection: Binding(get: { current.translation }, set: { setBible("translation", $0) })
          ) {
            ForEach(translations, id: \.code) { translation in
              Text(translation.available ? translation.name : "\(translation.name), not available")
                .tag(translation.code).disabled(!translation.available)
            }
          }.followsTheme()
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
    lastChange = { change(path, args, apply: apply) }
    saving = true
    Task {
      defer { saving = false }
      do {
        guard owner == account.owner else { return }
        try await account.send(path, args)
        if account.owner == owner {
          lastChange = nil
          await apply()
        }
      } catch {
        if owner != account.owner { lastChange = nil }
        problem = error.told("Couldn’t save this setting. Try again.")
      }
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
    guard let owner = account.owner else {
      reader = nil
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
    guard !Task.isCancelled, account.owner == owner else { return }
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
