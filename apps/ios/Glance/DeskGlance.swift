import Foundation

struct DeskGlance: Codable, Equatable, Sendable {
  struct Piece: Codable, Equatable, Sendable {
    let id: UUID
    let title: String
    let source: String
    let minutes: Int
    let progress: Double
  }

  var current: Piece?

  private static let vault = DeskVault(key: "desk")

  static func read() -> DeskGlance {
    vault.read().flatMap { try? JSONDecoder().decode(DeskGlance.self, from: $0) } ?? DeskGlance()
  }

  func write() throws { try Self.vault.write(JSONEncoder().encode(self)) }
}
