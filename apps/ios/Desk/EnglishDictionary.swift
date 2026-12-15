import Foundation
import NaturalLanguage
import SQLite3

struct WordMeaning: Identifiable, Equatable, Sendable {
  let id: Int
  let word: String
  let part: String
  let pronunciation: String
  let definition: String
  let clues: String
  var score = 0

  static func preview(_ meanings: [Self]) -> [Self] {
    guard let first = meanings.first else { return [] }
    guard !first.pronunciation.isEmpty,
      let alternate = meanings.first(where: {
        $0.score == first.score && !$0.pronunciation.isEmpty
          && $0.pronunciation != first.pronunciation
      })
    else { return [first] }
    return [first, alternate]
  }

  var heading: String {
    pronunciation.isEmpty ? part : "\(part)  /\(pronunciation)/"
  }
}

actor EnglishDictionary {
  static let shared = EnglishDictionary()

  private enum LookupFailure: Error { case missing, unreadable }

  func meanings(in context: DefinitionContext) throws -> [WordMeaning] {
    guard let file = Bundle.main.url(forResource: "English", withExtension: "sqlite")
    else { throw LookupFailure.missing }
    let term = Self.key(context.word)
    let tagger = NLTagger(tagSchemes: [.lexicalClass, .lemma])
    let sentence = context.sentence
    tagger.string = sentence
    tagger.setLanguage(.english, range: sentence.startIndex..<sentence.endIndex)
    let index = String.Index(utf16Offset: context.sentenceRange.location, in: sentence)
    let kind = tagger.tag(at: index, unit: .word, scheme: .lexicalClass).0
    let lemma =
      term.contains(" ") ? nil : tagger.tag(at: index, unit: .word, scheme: .lemma).0?.rawValue
    let candidate = lemma.map(Self.key) ?? term
    var db: OpaquePointer?
    defer { if let db { sqlite3_close(db) } }
    guard sqlite3_open_v2(file.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      throw LookupFailure.unreadable
    }
    let sql = """
      SELECT sense, COALESCE(NULLIF(base, ''), word), part, sound, definition, clues FROM words
      WHERE word IN (?1, ?2)
      ORDER BY (word = ?1) DESC, rowid
      """
    var stmt: OpaquePointer?
    defer { if let stmt { sqlite3_finalize(stmt) } }
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
      throw LookupFailure.unreadable
    }
    let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    guard sqlite3_bind_text(stmt, 1, term, -1, copy) == SQLITE_OK,
      sqlite3_bind_text(stmt, 2, candidate, -1, copy) == SQLITE_OK
    else { throw LookupFailure.unreadable }
    func string(_ column: Int32) -> String {
      guard let value = sqlite3_column_text(stmt, column) else { return "" }
      return String(cString: value)
    }
    var seen = Set<Int>()
    var rows = [WordMeaning]()
    while true {
      try Task.checkCancellation()
      let status = sqlite3_step(stmt)
      if status == SQLITE_DONE { break }
      guard status == SQLITE_ROW else { throw LookupFailure.unreadable }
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
        WordMeaning(
          id: id, word: string(1), part: part, pronunciation: string(3), definition: string(4),
          clues: string(5)))
    }
    guard rows.count > 1, let range = Range(context.sentenceRange, in: sentence) else {
      return rows
    }
    let preceding = sentence[..<range.lowerBound].lowercased().split { !$0.isLetter }.reversed()
    let following = sentence[range.upperBound...].lowercased().split { !$0.isLetter }
    let reach = 6
    var nearby = [String: Int]()
    for side in [Array(preceding.prefix(reach)), Array(following.prefix(reach))] {
      for (distance, word) in side.enumerated() {
        let key = String(word)
        if key == term { break }
        if key != candidate { nearby[key] = max(nearby[key] ?? 0, reach - distance) }
      }
    }
    let preferred = kind?.rawValue.lowercased()
    for index in rows.indices {
      let row = rows[index]
      let match = row.clues.split(separator: " ").compactMap { nearby[String($0)] }.max() ?? 0
      let evidence = max(0, 2 * match - index)
      rows[index].score = evidence + (row.part == preferred ? 2 * reach + 1 : 0)
    }
    return rows.sorted { $0.score > $1.score }
  }

  private static func key(_ term: String) -> String {
    term.precomposedStringWithCanonicalMapping.lowercased().replacingOccurrences(of: "’", with: "'")
  }
}
