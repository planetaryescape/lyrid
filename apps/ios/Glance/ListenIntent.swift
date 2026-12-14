import AppIntents

enum DeskIntentError: Error, CustomLocalizedStringResourceConvertible {
  case empty
  case silent

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .empty: "There is nothing to read on this device. Save an article in Marginalia first."
    case .silent: "Marginalia couldn’t start reading aloud. Open the app and try again."
    }
  }
}

struct ListenIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Read aloud"
  static let description = IntentDescription(
    "Reads your current article aloud with the device voice. Runs again to pause or resume.",
    categoryName: "Listen")
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
    .result(dialog: try await listen(nil))
  }
}

extension AppIntent {
  @MainActor func listen(_ id: UUID?) async throws -> IntentDialog {
    guard let listen = DeskDoor.shared.listen else { throw DeskIntentError.silent }
    switch try listen(id) {
    case .reading(let title): return "Reading “\(title)”."
    case .paused(let title): return "Paused “\(title)”."
    case .empty: throw DeskIntentError.empty
    case .locked:
      try await continueInForeground(alwaysConfirm: false)
      DeskDoor.shared.errand = .listen(id)
      return "Opening your desk."
    }
  }
}

struct OpenDeskIntent: AppIntent {
  static let title: LocalizedStringResource = "Open reading desk"
  static let description = IntentDescription(
    "Opens Marginalia at the desk.", categoryName: "Read")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor func perform() async throws -> some IntentResult {
    DeskDoor.shared.errand = .desk
    return .result()
  }
}

struct ContinueReadingIntent: AppIntent {
  static let title: LocalizedStringResource = "Continue reading"
  static let description = IntentDescription(
    "Opens the article you were reading, at your place.", categoryName: "Read")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor func perform() async throws -> some IntentResult {
    DeskDoor.shared.errand = .resume
    return .result()
  }
}
