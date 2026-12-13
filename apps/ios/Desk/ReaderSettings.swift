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

struct ReaderSettings: View {
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @AppStorage("serif") private var serif = true
  @AppStorage("warm") private var warm = false
  @AppStorage("scale") private var scale = 1.0
  @AppStorage("singleReader") private var singleReader = ""
  @AppStorage("marginSuggestions") private var suggestions = true
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @State private var voices: VoiceCatalogue?
  @State private var models: ModelCatalogue?
  @State private var scripture: ScripturePreferences?
  @State private var translations = [ScripturePreferences.Translation]()
  @State private var saving = false
  @State private var loading = false
  @State private var failed = false
  @State private var problem: String?
  @State private var disabling = false
  let online: (URL) -> Void

  var body: some View {
    PaperForm {
      Section("Reading") {
        Text("What stays with us when we close a book?")
          .font(.system(size: 20 * scale, design: serif ? .serif : .default))
          .padding(.vertical, 12)
          .listRowBackground(
            DeskColor.surface.overlay(warm ? Color.orange.opacity(0.08) : .clear))
        LabeledContent("Type size") {
          Slider(value: $scale, in: 0.8...1.6, step: 0.1).frame(maxWidth: 180)
            .accessibilityValue(scale.formatted(.percent))
        }
        Toggle("Serif type", isOn: $serif)
        Toggle("Warm paper", isOn: $warm)
      }
      Section {
        Picker("Speed", selection: Binding(get: { player.rate }, set: { player.rate = $0 })) {
          ForEach(Narrator.speeds, id: \.self) { speed in
            Text("\(speed.formatted())×").tag(speed)
          }
        }
        if let voices {
          Picker(
            "Account voice",
            selection: Binding(
              get: { voices.selected },
              set: { value in
                change("userSettings:setSpeechVoice", ["voice": value]) {
                  self.voices?.selected = value
                }
              })
          ) {
            ForEach(voices.voices) { voice in
              Text("\(voice.name) · \(voice.character)").tag(voice.id)
            }
          }.disabled(saving)
        }
      } header: {
        Text("Listen")
      } footer: {
        Text(
          "Device voice works offline. Your account voice uses OpenRouter credit when you choose it in an article."
        )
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
        )
      }
      ChatGPTPlanSection(changed: load, online: online)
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
              "\(panel.name). Each one reads the piece, then Gemini checks what they found and writes the margin. It costs several times more than one model."
            )
          }.disabled(saving)
        }
      }
      if let scripture { bible(scripture).disabled(saving) }
      if account.owner != nil {
        if loading { ProgressView("Loading preferences…") }
        if failed {
          Button("Retry loading account preferences") { Task { await load() } }
        }
        Section("Account") {
          Button("Sign-in methods and AI providers", systemImage: "person.badge.key") {
            online(AccountReader.root.appending(path: "account"))
          }
          Button("Reading sources and imports", systemImage: "tray.and.arrow.down") {
            online(AccountReader.root.appending(path: "feeds"))
          }
        }
      }
      Section {
        Link("Privacy policy", destination: AccountReader.root.appending(path: "privacy"))
        LabeledContent(
          "Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—")
      }
    }
    .navigationTitle("Settings")
    .task(id: account.owner) { await load() }
    .alert(
      "Couldn’t save this setting",
      isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
    ) {
      Button("OK") { problem = nil }
    } message: {
      Text(problem ?? "")
    }
    .confirmationDialog(
      "Turn off Bible reading and stop pending studies?", isPresented: $disabling,
      titleVisibility: .visible
    ) {
      Button("Turn off Bible reading", role: .destructive) { setBible("enabled", false) }
    }
  }

  private func model(_ name: String, role: String, _ catalogue: ModelCatalogue) -> some View {
    Picker(
      name,
      selection: Binding<String>(
        get: { (catalogue.selected[role] ?? nil) ?? "" },
        set: { value in
          change("userSettings:setModel", ["role": role, "model": value]) {
            models?.selected[role] = value
          }
        })
    ) {
      ForEach(catalogue.available) { model in Text(model.name).tag(model.id) }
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
              Text(translation.name).tag(translation.code).disabled(!translation.available)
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
      } catch { problem = "Check your connection and try again." }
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
    failed = voices == nil || models == nil || scripture == nil
    if scripture?.enabled == true {
      do {
        let list: [ScripturePreferences.Translation] = try await account.query("bible:translations")
        if !Task.isCancelled { translations = list }
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}
