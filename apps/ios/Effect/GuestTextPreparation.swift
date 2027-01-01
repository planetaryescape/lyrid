import Foundation

enum GuestTextPreparation {
  struct Prepared: Codable {
    let title: String
    let paragraphs: [String]
  }

  static func prepare(title: String, text: String) -> Prepared? {
    let paragraphs = text.trimmingCharacters(in: .whitespacesAndNewlines)
      .components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
    guard let first = paragraphs.first else { return nil }
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return Prepared(title: name.isEmpty ? String(first.prefix(65)) : name, paragraphs: paragraphs)
  }
}
