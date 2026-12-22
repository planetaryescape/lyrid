import SwiftUI

protocol PlainError: LocalizedError {}

extension ReaderError: PlainError {}
extension Refusal: PlainError {}
extension StoreError: PlainError {}
extension PDFReadError: PlainError {}
extension FeedFileError: PlainError {}
extension ShelfAction.Busy: PlainError {}

extension Error {
  var plain: String {
    if let own = self as? PlainError, let sentence = own.errorDescription { return sentence }
    return self is URLError ? ReaderError.unreachable.rawValue : ReaderError.service.rawValue
  }

  func blocking(_ outcome: String) -> String {
    switch self as? ReaderError {
    case .login: plain
    case .unreachable: "\(outcome) Lyrid can’t be reached. Check your connection."
    case .service: "\(outcome) Lyrid couldn’t answer. Wait a moment, then try again."
    case nil where self is URLError: ReaderError.unreachable.blocking(outcome)
    default: "\(outcome) \(plain)"
    }
  }

  func told(_ fallback: String) -> String {
    if self as? ReaderError == .login { return "You’re signed out. Sign in, then try again." }
    return (self as? Refusal)?.reason ?? fallback
  }
}

enum WayOn: Equatable {
  case signIn
  case settings(SettingsPage?)

  init?(_ sentence: String) {
    if sentence.hasPrefix("Sign in") || sentence.hasPrefix("You’re signed out") {
      self = .signIn
    } else if sentence.contains("in Settings") {
      self = .settings(Self.page(sentence))
    } else {
      return nil
    }
  }

  private static func page(_ sentence: String) -> SettingsPage? {
    let services = [
      "provider", "reading service", "ChatGPT", "key", "connections", "OpenRouter", "Answer with",
      "how Lyrid answers", "model",
    ].contains { sentence.contains($0) }
    let bible = sentence.contains("Bible reading")
    if services { return bible ? nil : .services }
    if bible { return .reading }
    return sentence.contains("voice") ? .voices : nil
  }

  static func title(_ sentence: String, _ page: SettingsPage?) -> String {
    guard let page else { return "Open Settings" }
    let connects = sentence.contains(/\b(Connect|connect|Reconnect|Add)\b/)
    return connects && [.services, .voices].contains(page)
      ? "Connect a service" : "Open \(page.title)"
  }
}

extension EnvironmentValues {
  @Entry var inSettings = false
}

struct SignInButton: View {
  @Environment(AccountReader.self) private var account
  @State private var showing = false
  var title = "Sign in"

  var body: some View {
    Button(title) { showing = true }
      .sheet(isPresented: $showing) { SignIn() }
  }
}

struct SettingsButton: View {
  @State private var showing = false
  let title: String
  let page: SettingsPage?

  var body: some View {
    Button(title) { showing = true }
      .sheet(isPresented: $showing) { SettingsSheet(page: page) }
  }
}

struct SettingsSheet: View {
  @Environment(\.dismiss) private var dismiss
  let page: SettingsPage?

  var body: some View {
    NavigationStack {
      Group {
        if let page { SettingsPageView(page: page) } else { ReaderSettings() }
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .escape { dismiss() }
    }
    .tint(DeskColor.ink).presentationBackground(DeskColor.page)
  }
}

struct WayOnButton: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.inSettings) private var inSettings
  private let sentence: String
  private let way: WayOn?

  init(_ sentence: String) {
    self.sentence = sentence
    way = WayOn(sentence)
  }

  var body: some View {
    switch way {
    case .signIn where account.owner == nil: SignInButton().buttonStyle(DeskLink())
    case .settings(let page) where !inSettings:
      SettingsButton(title: WayOn.title(sentence, page), page: page).buttonStyle(DeskLink())
    default: EmptyView()
    }
  }
}

struct SignedOutBlank: View {
  @Environment(AccountReader.self) private var account
  private let title: String
  private let symbol: String

  init(_ title: String, systemImage symbol: String = "person.crop.circle") {
    self.title = title
    self.symbol = symbol
  }

  var body: some View {
    PaperBlank {
      Label(account.away ? "You’re offline" : title, systemImage: symbol)
    } description: {
      if account.away {
        Text("This screen needs your account. Your downloads still work.")
      }
    } actions: {
      if account.away {
        Button("Try again") { account.reconnect() }.buttonStyle(DeskButton())
      } else if account.loading {
        ProgressView("Connecting…")
      } else {
        SignInButton().buttonStyle(DeskButton(primary: true))
      }
    }
  }
}

extension AccountReader {
  var away: Bool { owner == nil && failed }
}

extension Text {
  static func quiet(_ words: String) -> Text { Text(words).foregroundStyle(DeskColor.muted) }
}

private struct Notices: ViewModifier {
  @Environment(Library.self) private var library
  @Environment(AccountReader.self) private var account
  @State private var signingIn = false
  @State private var settings = false
  @State private var page: SettingsPage?
  let showing: Bool

  private var way: WayOn? {
    let way = library.message.flatMap(WayOn.init)
    return way == .signIn && account.owner != nil ? nil : way
  }

  func body(content: Content) -> some View {
    content
      .question(
        "Lyrid",
        isPresented: Binding(
          get: { showing && library.message != nil }, set: { if !$0 { library.message = nil } })
      ) {
        switch way {
        case .signIn: Button("Sign in") { signingIn = true }
        case .settings(let place):
          Button(WayOn.title(library.message ?? "", place)) {
            page = place
            settings = true
          }
        case nil: EmptyView()
        }
        Button(way == nil ? "OK" : "Not now", role: .cancel) {}
      } message: {
        Text(library.message ?? "")
      }
      .sheet(isPresented: $signingIn) { SignIn() }
      .sheet(isPresented: $settings) { SettingsSheet(page: page) }
  }
}

extension View {
  func notices(when showing: Bool = true) -> some View { modifier(Notices(showing: showing)) }
}
