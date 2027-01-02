import Foundation
import NaturalLanguage
import SQLite3

enum EnglishDictionaryLookup {
  enum LookupError: Error {
    case missing
    case unreadable
    case invalidRequest
  }

  private struct Row {
    let id: Int
    let word: String
    let part: String
    let pronunciation: String
    let definition: String
    let clues: String
    var score = 0
  }

  private static let maxWordLength = 200
  private static let maxSentenceLength = 20_000
  private static let reach = 6

  static func meanings(_ request: Any?) throws -> [[String: Any]] {
    guard let fields = request as? [String: Any],
      fields.keys.allSatisfy({ ["word", "sentence", "offset"].contains($0) }),
      let rawWord = fields["word"] as? String
    else { throw LookupError.invalidRequest }
    guard !rawWord.isEmpty, rawWord.utf16.count <= maxWordLength else {
      throw LookupError.invalidRequest
    }
    let sentence: String
    if let value = fields["sentence"] {
      guard let text = value as? String, text.utf16.count <= maxSentenceLength else {
        throw LookupError.invalidRequest
      }
      sentence = text
    } else {
      sentence = ""
    }
    let offset: Int?
    if let value = fields["offset"] {
      guard let number = integer(value) else { throw LookupError.invalidRequest }
      offset = number
    } else {
      offset = nil
    }
    guard let file = Bundle.main.url(forResource: "English", withExtension: "sqlite") else {
      throw LookupError.missing
    }
    let term = key(rawWord)
    let selected = selectedRange(in: sentence, word: rawWord, offset: offset)
    var kind: String?
    var candidate = term
    if !sentence.isEmpty, let selected {
      let tagger = NLTagger(tagSchemes: [.lexicalClass, .lemma])
      tagger.string = sentence
      tagger.setLanguage(.english, range: sentence.startIndex..<sentence.endIndex)
      kind = tagger.tag(at: selected.lowerBound, unit: .word, scheme: .lexicalClass).0?
        .rawValue.lowercased()
      if !term.contains(" "),
        let lemma = tagger.tag(at: selected.lowerBound, unit: .word, scheme: .lemma).0?
          .rawValue
      {
        candidate = key(lemma)
      }
    }
    var db: OpaquePointer?
    defer { if let db { sqlite3_close(db) } }
    guard sqlite3_open_v2(file.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      throw LookupError.unreadable
    }
    let sql = """
      SELECT sense, COALESCE(NULLIF(base, ''), word), part, sound, definition, clues FROM words
      WHERE word IN (?1, ?2)
      ORDER BY (word = ?1) DESC, rowid
      """
    var stmt: OpaquePointer?
    defer { if let stmt { sqlite3_finalize(stmt) } }
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
      throw LookupError.unreadable
    }
    let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    guard sqlite3_bind_text(stmt, 1, term, -1, copy) == SQLITE_OK,
      sqlite3_bind_text(stmt, 2, candidate, -1, copy) == SQLITE_OK
    else { throw LookupError.unreadable }
    func string(_ column: Int32) -> String {
      guard let value = sqlite3_column_text(stmt, column) else { return "" }
      return String(cString: value)
    }
    var seen = Set<Int>()
    var rows = [Row]()
    while true {
      let status = sqlite3_step(stmt)
      if status == SQLITE_DONE { break }
      guard status == SQLITE_ROW else { throw LookupError.unreadable }
      let id = Int(sqlite3_column_int64(stmt, 0))
      guard seen.insert(id).inserted else { continue }
      let part: String
      switch string(2) {
      case "n": part = "noun"
      case "v": part = "verb"
      case "a", "s": part = "adjective"
      case "r": part = "adverb"
      default: continue
      }
      rows.append(
        Row(
          id: id, word: string(1), part: part, pronunciation: string(3),
          definition: string(4), clues: string(5)))
    }
    if rows.count > 1, let selected {
      let preceding = sentence[..<selected.lowerBound].lowercased().split { !$0.isLetter }
        .reversed()
      let following = sentence[selected.upperBound...].lowercased().split { !$0.isLetter }
      var nearby = [String: Int]()
      for side in [Array(preceding.prefix(reach)), Array(following.prefix(reach))] {
        for (distance, word) in side.enumerated() {
          let key = String(word)
          if key == term { break }
          if key != candidate { nearby[key] = max(nearby[key] ?? 0, reach - distance) }
        }
      }
      for index in rows.indices {
        let row = rows[index]
        let match = row.clues.split(separator: " ").compactMap { nearby[String($0)] }.max() ?? 0
        let evidence = max(0, 2 * match - index)
        rows[index].score = evidence + (row.part == kind ? 2 * reach + 1 : 0)
      }
      rows.sort { $0.score > $1.score }
    }
    return rows.map { row in
      [
        "id": row.id,
        "word": row.word,
        "part": row.part,
        "pronunciation": row.pronunciation,
        "definition": row.definition,
      ]
    }
  }

  private static func key(_ term: String) -> String {
    term.precomposedStringWithCanonicalMapping.lowercased().replacingOccurrences(of: "’", with: "'")
  }

  private static func integer(_ value: Any) -> Int? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double >= 0, double <= Double(Int32.max),
      double.rounded(.towardZero) == double
    else { return nil }
    return Int(double)
  }

  private static func selectedRange(
    in sentence: String, word: String, offset: Int?
  ) -> Range<String.Index>? {
    guard !sentence.isEmpty else { return nil }
    let ns = sentence as NSString
    let length = (word as NSString).length
    if let offset, offset >= 0, offset + length <= ns.length {
      let candidate = NSRange(location: offset, length: length)
      if ns.substring(with: candidate).compare(word, options: .caseInsensitive) == .orderedSame,
        let range = Range(candidate, in: sentence)
      {
        return range
      }
    }
    return sentence.range(of: word, options: .caseInsensitive)
  }
}
