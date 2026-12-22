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

enum SettingsPage: Hashable {
  case account, reading, services, voices, sources, device, about

  var title: String {
    switch self {
    case .account: "Account"
    case .reading: "Reading"
    case .services: "AI services"
    case .voices: "Voices"
    case .sources: "Sources"
    case .device: "This device"
    case .about: "Help and about"
    }
  }

  var symbol: String {
    switch self {
    case .account: "person.crop.circle"
    case .reading: "textformat.size"
    case .services: "text.bubble"
    case .voices: "headphones"
    case .sources: "newspaper"
    case .device: "iphone"
    case .about: "questionmark.circle"
    }
  }
}

struct SettingsPageView: View {
  let page: SettingsPage

  var body: some View {
    switch page {
    case .account: AccountSettings()
    case .reading: ReadingSettings()
    case .services: ServiceSettings()
    case .voices: VoiceSettings()
    case .sources: FeedSources()
    case .device: DeviceSettings()
    case .about: AboutSettings()
    }
  }
}

struct ReaderSettings: View {
  @Environment(AccountReader.self) private var account
  @State private var reader: ReaderIdentity?
  @State private var loading = false
  @State private var failed = false

  var body: some View {
    PaperForm {
      if account.owner != nil {
        if failed {
          Section {
            SettingsTrouble(loading: loading) { Task { await load() } }
          }
        }
        Section {
          NavigationLink {
            SettingsPageView(page: .account)
          } label: {
            Label {
              VStack(alignment: .leading, spacing: 2) {
                Text(SettingsPage.account.title)
                if let reader {
                  Text(reader.email + (reader.isOwner ? " · Owner" : ""))
                    .font(.footnote).foregroundStyle(DeskColor.muted)
                }
              }
            } icon: {
              Image(systemName: SettingsPage.account.symbol)
            }
          }
        }
      } else {
        SignedOutSection()
      }
      Section {
        row(.reading)
        row(.services)
        row(.voices)
        if account.owner != nil { row(.sources) }
        row(.device)
      }
      if account.owner != nil, reader?.isOwner == true { OwnerSection() }
      Section { row(.about) }
    }
    .navigationTitle("Settings").environment(\.inSettings, true)
    .task(id: account.owner) { await load() }
  }

  private func row(_ page: SettingsPage) -> some View {
    NavigationLink {
      SettingsPageView(page: page)
    } label: {
      Label(page.title, systemImage: page.symbol)
    }
  }

  private func load() async {
    guard let owner = account.owner else {
      reader = nil
      failed = false
      return
    }
    loading = true
    defer { loading = false }
    let found: ReaderIdentity? = try? await account.query("auth:currentReader")
    guard !Task.isCancelled, account.owner == owner else { return }
    reader = found
    failed = found == nil
  }
}
