import Foundation

struct PassageReference: Equatable, Identifiable {
  let book: BibleBook
  let chapter: Int
  let lastChapter: Int
  let verse: Int?
  let lastVerse: Int?
  var id: String { key }

  init?(_ text: String) {
    let pattern =
      /^(.*?)\s+([0-9]{1,3})(?::([0-9]{1,3})(?:\s*[-–]\s*([0-9]{1,3}))?|\s*[-–]\s*([0-9]{1,3}))?$/
    guard let match = text.trimmed.wholeMatch(of: pattern), let chapter = Int(match.output.2)
    else { return nil }
    let name = match.output.1.replacing(".", with: "").lowercased()
      .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard
      let book = BibleBook.all.first(where: {
        $0.name.lowercased() == name || $0.id.lowercased() == name
          || ($0.id == "PSA" && name == "psalm") || ($0.id == "SNG" && name == "song of songs")
      })
    else { return nil }
    let lastChapter = match.output.5.flatMap { Int($0) } ?? chapter
    let verse = match.output.3.flatMap { Int($0) }
    let lastVerse = match.output.4.flatMap { Int($0) } ?? verse
    guard chapter >= 1, lastChapter >= chapter, lastChapter <= book.chapters,
      lastChapter - chapter <= 2
    else { return nil }
    if let verse, let lastVerse {
      guard verse >= 1, lastVerse >= verse, lastVerse <= 176 else { return nil }
    }
    self.book = book
    self.chapter = chapter
    self.lastChapter = lastChapter
    self.verse = verse
    self.lastVerse = lastVerse
  }

  init?(key: String) {
    let pattern =
      /^([1-3]?[A-Z]{2,3})\.([0-9]+)(?:\.([0-9]+))?(?:-([1-3]?[A-Z]{2,3})\.([0-9]+)(?:\.([0-9]+))?)?$/
    guard let match = key.wholeMatch(of: pattern) else { return nil }
    let (_, code, chapter, verse, lastCode, lastChapter, lastVerse) = match.output
    guard let book = BibleBook.all.first(where: { $0.id == code }) else { return nil }
    if let lastCode, lastCode != code { return nil }
    if verse != nil, let lastChapter, lastChapter != chapter { return nil }
    let place =
      verse.map { ":\($0)" + (lastVerse.map { "-\($0)" } ?? "") }
      ?? lastChapter.map { "-\($0)" } ?? ""
    self.init("\(book.name) \(chapter)\(place)")
    guard self.key == key else { return nil }
  }

  var text: String {
    if let verse, let lastVerse {
      return "\(book.name) \(chapter):\(verse)" + (lastVerse == verse ? "" : "-\(lastVerse)")
    }
    return "\(book.name) \(chapter)" + (lastChapter == chapter ? "" : "-\(lastChapter)")
  }

  var label: String { text.replacing("-", with: "–") }

  var key: String {
    let start = "\(book.id).\(chapter)" + (verse.map { ".\($0)" } ?? "")
    let end = "\(book.id).\(lastChapter)" + (lastVerse.map { ".\($0)" } ?? "")
    return start == end ? start : "\(start)-\(end)"
  }

  static func named(in text: String) -> String {
    text.replacing(/\b[A-Z1-3][A-Z]{2}\.\d+\.\d+(?:-[A-Z1-3][A-Z]{2}\.\d+\.\d+)?\b/) {
      label(String($0.output))
    }
  }

  static func label(_ key: String) -> String { PassageReference(key: key)?.label ?? key }

  static func cited(in text: String) -> [PassageReference] {
    let text = text.clipped(to: 20_000)
    var found = [PassageReference]()
    for match in citation.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
      guard let range = Range(match.range, in: text),
        let reference = PassageReference(String(text[range])), !found.contains(reference)
      else { continue }
      found.append(reference)
      if found.count == 8 { break }
    }
    return found
  }

  private static let citation: NSRegularExpression = {
    let names = (BibleBook.all.flatMap { [$0.name, $0.id] } + ["Psalm", "Song of Songs"])
      .sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
    return try! NSRegularExpression(
      pattern:
        #"(?<![\p{L}\p{N}])("# + names
        + #")\s+([0-9]{1,3})(?::([0-9]{1,3})(?:\s*[-–]\s*([0-9]{1,3}))?|\s*[-–]\s*([0-9]{1,3}))?(?![\p{L}\p{N}:\-–])"#,
      options: .caseInsensitive)
  }()
}

struct StudyVerse: Equatable, Identifiable {
  let paragraph: Int
  let chapter: Int
  let verse: Int
  var id: Int { paragraph }
  var label: String { "\(chapter):\(verse)" }
}

extension Story {
  var studyVerses: [StudyVerse] {
    paragraphs.enumerated().compactMap { index, line in
      guard let parts = EditionText.place(ofLine: line)?.split(separator: "."),
        let chapter = Int(parts[0]), let verse = Int(parts[1])
      else { return nil }
      return StudyVerse(paragraph: index, chapter: chapter, verse: verse)
    }
  }

  var passage: PassageReference? { scripture.flatMap { PassageReference($0.reference) } }

  func paragraph(ofVerse key: String) -> Int? {
    guard let wanted = PassageReference(key: key), wanted.book == passage?.book else { return nil }
    return studyVerses.first { $0.chapter == wanted.chapter && $0.verse == wanted.verse }?.paragraph
  }
}
