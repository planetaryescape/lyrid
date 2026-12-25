import SwiftUI

@MainActor @Observable final class SettingChange {
  private(set) var busy = false
  var problem: String?
  private(set) var retry: (() -> Void)?

  func send(
    _ account: AccountReader, _ path: String, _ args: [String: Any],
    apply: @escaping @MainActor () async -> Void
  ) {
    guard let owner = account.owner, !busy else { return }
    retry = { [weak self] in self?.send(account, path, args, apply: apply) }
    busy = true
    Task {
      defer { busy = false }
      do {
        guard owner == account.owner else { return }
        try await account.send(path, args)
        if account.owner == owner {
          retry = nil
          await apply()
        }
      } catch {
        if owner != account.owner { retry = nil }
        problem = error.told("Couldn’t save this setting. Try again.")
      }
    }
  }
}

private struct SettingFailure: ViewModifier {
  let change: SettingChange

  func body(content: Content) -> some View {
    content.question(
      "Couldn’t save this setting",
      isPresented: Binding(
        get: { change.problem != nil }, set: { if !$0 { change.problem = nil } })
    ) {
      if let retry = change.retry {
        Button("Try again") {
          change.problem = nil
          retry()
        }
      }
      if change.problem?.contains("Sign in") == true {
        SignInButton(title: "Sign in")
      }
      Button("Close", role: .cancel) { change.problem = nil }
    } message: {
      Text(change.problem ?? "")
    }
  }
}

struct SettingsTrouble: View {
  let loading: Bool
  let retry: () -> Void

  var body: some View {
    if loading {
      ProgressView("Loading preferences…")
    } else {
      RetryRow(
        message: "Some of your account settings didn’t load. Check your connection.",
        retry: retry)
    }
  }
}

extension View {
  fileprivate func settings(_ page: SettingsPage) -> some View {
    navigationTitle(page.title).environment(\.inSettings, true)
  }
}

struct AccountSettings: View {
  @Environment(AccountReader.self) private var account
  @State private var reader: ReaderIdentity?
  @State private var stuck: String?
  @State private var leaving = false
  @State private var leavingLocally = false

  var body: some View {
    PaperForm {
      if account.owner != nil {
        Section(reader.map { $0.email + ($0.isOwner ? " · Owner" : "") } ?? "Account") {
          LabeledContent("Server", value: account.server.origin)
          NavigationLink("Signing in") { SigningIn() }
          Button("Sign out") { leaving = true }
            .question("Sign out of Lyrid on this device?", isPresented: $leaving) {
              Button("Sign out", role: .destructive, action: signOut)
              Button("Cancel", role: .cancel) {}
            } message: {
              Text("Your account downloads stay here, locked, until you sign in again.")
            }
        }
        if reader?.isOwner == false {
          Section { NavigationLink("Delete my account") { AccountDeletion() } }
        }
      } else {
        SignedOutSection()
      }
    }
    .settings(.account)
    .question("Sign out on this device?", isPresented: $leavingLocally) {
      LeaveOnDevice()
    } message: {
      Text(LeaveOnDevice.warning)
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
    .task(id: account.owner) {
      reader = nil
      let found: ReaderIdentity? = try? await account.query("auth:currentReader")
      if !Task.isCancelled { reader = found }
    }
  }

  private func signOut() {
    Task {
      do { try await account.signOut() } catch {
        stuck = "Signing out didn’t go through. Check your connection and try again."
      }
    }
  }
}

private struct LeaveOnDevice: View {
  static let warning =
    "Your downloads and unsent changes stay locked here until you sign in to the same server and account. Your session on the server may stay active."
  @Environment(AccountReader.self) private var account

  var body: some View {
    Button("Sign out on this device", role: .destructive) {
      Task { await account.leaveOnDevice() }
    }
    Button("Cancel", role: .cancel) {}
  }
}

struct SignedOutSection: View {
  @Environment(AccountReader.self) private var account
  @State private var choosingServer = false
  @State private var leavingLocally = false

  var body: some View {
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
            .question("Sign out on this device?", isPresented: $leavingLocally) {
              LeaveOnDevice()
            } message: {
              Text(LeaveOnDevice.warning)
            }
        } else {
          Button(account.server == .hosted ? "Use your own server" : "Change server") {
            choosingServer = true
          }
          .sheet(isPresented: $choosingServer) { ReaderServerPicker() }
        }
      }
    }
  }
}

struct ReadingSettings: View {
  @Environment(AccountReader.self) private var account
  @State private var saving = SettingChange()
  @State private var scripture: ScripturePreferences?
  @State private var translations = [ScripturePreferences.Translation]()
  @State private var loading = false
  @State private var failed = false
  @State private var disabling = false

  var body: some View {
    PaperForm {
      if account.owner != nil, failed {
        Section { SettingsTrouble(loading: loading) { Task { await load() } } }
      }
      TypePanel()
      if let scripture { bible(scripture).disabled(saving.busy) }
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
    }
    .settings(.reading)
    .task(id: account.owner) { await load() }
    .modifier(SettingFailure(change: saving))
    .question(
      "Turn off Bible reading and stop pending studies?", isPresented: $disabling
    ) {
      Button("Turn off Bible reading", role: .destructive) { setBible("enabled", false) }
      Button("Cancel", role: .cancel) {}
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
    saving.send(account, "bible:setPreferences", [key: value]) {
      account.preferenceRevision += 1
      await load()
    }
  }

  private func load() async {
    guard let owner = account.owner else {
      scripture = nil
      failed = false
      return
    }
    loading = true
    defer { loading = false }
    let found: ScripturePreferences? = try? await account.query("bible:preferences")
    guard !Task.isCancelled, account.owner == owner else { return }
    scripture = found
    translations = []
    failed = found == nil
    guard found?.enabled == true else { return }
    let list: [ScripturePreferences.Translation]? = try? await account.query("bible:translations")
    guard !Task.isCancelled, account.owner == owner else { return }
    translations = list ?? []
    failed = list == nil
  }
}

struct ServiceSettings: View {
  @Environment(AccountReader.self) private var account
  @AppStorage("singleReader") private var singleReader = ""
  @AppStorage("marginSuggestions") private var suggestions = true
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @State private var saving = SettingChange()
  @State private var models: ModelCatalogue?
  @State private var loading = false
  @State private var failed = false

  var body: some View {
    PaperForm {
      if account.owner != nil {
        if failed {
          Section { SettingsTrouble(loading: loading) { Task { await load() } } }
        }
        Section {
          NavigationLink { ProviderKeys(changed: load) } label: {
            LabeledContent(
              "Reading services",
              value: models.map { $0.available.isEmpty ? "Connect" : "Connected" } ?? "")
          }
        } footer: {
          Text(
            "Connect OpenRouter, OpenAI or Anthropic with your own key for answers, margin notes, summaries and search. If you have a ChatGPT plan, you can use it below without a key."
          ).foregroundStyle(DeskColor.muted)
        }
      }
      ChatGPTPlanSection()
      if let models, !models.available.isEmpty {
        Section("Account models") {
          if !models.council { model("Annotations", role: "annotations", models) }
          model("Quick answers", role: "quick", models)
          model("Deep study", role: "deep", models)
        }.disabled(saving.busy)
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
          }.disabled(saving.busy)
        }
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
    }
    .settings(.services)
    .onChange(of: deviceOnly) { _, on in if on { account.plan.stop() } }
    .task(id: account.owner) { await load() }
    .modifier(SettingFailure(change: saving))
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
    saving.send(account, "userSettings:setModel", ["role": role, "model": value]) { await load() }
  }

  private func council(on: Bool, panel: ModelCatalogue.Model, _ catalogue: ModelCatalogue) {
    if on { singleReader = catalogue.overrides?["annotations"] ?? "" }
    let single = catalogue.available.first { $0.id == singleReader }?.id ?? ""
    setModel(on ? panel.id : single, role: "annotations")
  }

  private func load() async {
    guard let owner = account.owner else {
      models = nil
      failed = false
      return
    }
    loading = true
    defer { loading = false }
    let found: ModelCatalogue? = try? await account.query("userSettings:getModels")
    guard !Task.isCancelled, account.owner == owner else { return }
    models = found
    failed = found == nil
  }
}

struct VoiceSettings: View {
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @State private var preview = VoicePreview()
  @State private var voices: VoiceCatalogue?
  @State private var loading = false
  @State private var failed = false

  var body: some View {
    PaperForm {
      if account.owner != nil, failed {
        Section { SettingsTrouble(loading: loading) { Task { await load() } } }
      }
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
        DeviceVoicePicker(preview: preview)
        if let voices {
          NavigationLink {
            VoicePicker(voices) { self.voices = $0 }
          } label: {
            LabeledContent(
              "Account voice",
              value: voices.current?.available == false
                ? "Choose" : voices.current?.name ?? "Choose")
          }
        }
      } header: {
        Text("Listen")
      } footer: {
        Text(
          "Device voices work offline. An account voice sends text to your chosen service. Listening and preparing text can use provider credit."
        ).foregroundStyle(DeskColor.muted)
      }
    }
    .settings(.voices)
    .task(id: account.owner) { await load() }
  }

  private func load() async {
    guard let owner = account.owner else {
      voices = nil
      failed = false
      return
    }
    loading = true
    defer { loading = false }
    let found: VoiceCatalogue? = try? await account.query("userSettings:getSpeechVoice")
    guard !Task.isCancelled, account.owner == owner else { return }
    voices = found
    failed = found == nil
  }
}

struct DeviceSettings: View {
  @Environment(AccountReader.self) private var account

  var body: some View {
    PaperForm {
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
    }
    .settings(.device)
  }
}

struct AboutSettings: View {
  @State private var showingKeys = false

  var body: some View {
    PaperForm {
      Section {
        Link(ReadingSupport.address, destination: ReadingSupport.email)
          .contextMenu { ReadingSupport.copyAddress }
        if UIDevice.current.userInterfaceIdiom == .pad {
          Button("Keyboard shortcuts") { showingKeys = true }
        }
        NavigationLink("About Lyrid") { AboutLyrid() }
      }
      Section {
        ForEach(LegalPage.allCases, id: \.self) { page in
          NavigationLink(page.rawValue) { LegalText(page: page) }
        }
        NavigationLink("Open source licenses") { ReadingLicenses() }
        NavigationLink("Diagnostics") { DiagnosticsView() }
        LabeledContent(
          "Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—")
      }
    }
    .settings(.about)
    .sheet(isPresented: $showingKeys) { KeySheet() }
  }
}
