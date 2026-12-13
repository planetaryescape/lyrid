import SwiftUI

struct CompanionAnswer: Equatable {
  let text: String
  let onDevice: Bool
}

@MainActor enum Companion {
  nonisolated static let deviceOnlyKey = "answersOnDeviceOnly"

  static func answer(
    deviceOnly: Bool = UserDefaults.standard.bool(forKey: deviceOnlyKey),
    cloud: (() async throws -> String)?, device: (() async throws -> String)?
  ) async throws -> CompanionAnswer {
    var refusal: Error = deviceOnly ? ReaderError.device : .companion
    if let cloud, !deviceOnly {
      do {
        let text = try await cloud().trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw ReaderError.service }
        return CompanionAnswer(text: text, onDevice: false)
      } catch {
        try Task.checkCancellation()
        refusal = ReaderError.unanswered
      }
    }
    guard let device else { throw refusal }
    let text: String
    do { text = try await device() } catch {
      try Task.checkCancellation()
      throw refusal
    }
    try Task.checkCancellation()
    return CompanionAnswer(text: text, onDevice: true)
  }
}

extension AccountReader {
  func canAnswer(_ story: Story) -> Bool {
    owner != nil && (story.accountID == nil || story.accountID == owner && story.sync != nil)
  }

  func companion(_ args: [String: Any]) async throws -> String {
    try await invoke("action", "companion:respond", args)
  }
}
