import Foundation

enum GuestTextPreparation {
  struct Prepared: Codable {
    let title: String
    let paragraphs: [String]
  }

  static func prepare(title: String, text: String) -> Prepared? {
    let scalars = text.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars
    let newlines = CharacterSet.newlines
    let whitespace = CharacterSet.whitespaces
    var paragraphs: [String] = []
    var start: String.UnicodeScalarView.Index?
    var end = scalars.startIndex
    for index in scalars.indices {
      let scalar = scalars[index]
      if newlines.contains(scalar) {
        if let start { paragraphs.append(String(scalars[start..<end])) }
        start = nil
      } else if !whitespace.contains(scalar) {
        if start == nil { start = index }
        end = scalars.index(after: index)
      }
    }
    if let start { paragraphs.append(String(scalars[start..<end])) }
    guard let first = paragraphs.first else { return nil }
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return Prepared(title: name.isEmpty ? String(first.prefix(65)) : name, paragraphs: paragraphs)
  }
}
