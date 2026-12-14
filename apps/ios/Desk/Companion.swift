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
    let reply = try await first(
      deviceOnly: deviceOnly,
      cloud: cloud.map { ask in
        {
          let text = try await ask().trimmingCharacters(in: .whitespacesAndNewlines)
          guard !text.isEmpty else { throw ReaderError.service }
          return text
        }
      }, device: device)
    return CompanionAnswer(text: reply.value, onDevice: reply.onDevice)
  }

  static func first<Value>(
    deviceOnly: Bool = UserDefaults.standard.bool(forKey: deviceOnlyKey),
    cloud: (() async throws -> Value)?, device: (() async throws -> Value)?
  ) async throws -> (value: Value, onDevice: Bool) {
    var refusal: Error = deviceOnly ? ReaderError.device : .companion
    if let cloud, !deviceOnly {
      do {
        return (try await cloud(), false)
      } catch {
        try Task.checkCancellation()
        refusal = error as? Refusal ?? ReaderError.unanswered
      }
    }
    guard let device else { throw refusal }
    let value: Value
    do { value = try await device() } catch {
      try Task.checkCancellation()
      throw refusal
    }
    try Task.checkCancellation()
    return (value, true)
  }
}

extension AccountReader {
  func canAnswer(_ story: Story) -> Bool {
    owner != nil && (story.accountID == nil || story.accountID == owner && story.sync != nil)
  }

  func silence(deviceOnly: Bool) -> String {
    let reason: ReaderError =
      deviceOnly ? .device : away ? .unreachable : owner == nil ? .companion : .service
    return reason.rawValue
  }

  func companion(_ args: [String: Any]) async throws -> String {
    try await invoke("action", "companion:respond", args)
  }
}
