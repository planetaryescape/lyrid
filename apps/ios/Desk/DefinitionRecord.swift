import Foundation
import NaturalLanguage

struct DefinitionContext: Equatable {
  let selectionRange: NSRange
  let sentenceRange: NSRange
  let markedSentence: String
  let word: String
  let sentence: String
  let occurrence: Int
  let paragraph: Int
  let nativeParagraph: Int
  let excerpt: String
  let contextOccurrence: Int

  func passage(expanded: Bool) -> (text: String, selection: NSRange) {
    let limit = max(210, sentenceRange.length + 90)
    guard !expanded, sentence.utf16.count > limit else { return (sentence, sentenceRange) }
    let (line, start) = Self.window(sentence, around: sentenceRange.location, limit: limit)
    let offset = sentenceRange.location - start + (start > 0 ? 1 : 0)
    let selection = NSRange(location: offset, length: sentenceRange.length)
    guard offset >= 0, Range(selection, in: line) != nil else { return (sentence, sentenceRange) }
    return (line, selection)
  }

  private static let around = CharacterSet.whitespacesAndNewlines.union(
    CharacterSet(charactersIn: ".,;:!?\"'“”‘’()[]{}<>«»"))

  static func squash(_ text: String) -> String {
    text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }

  private static func occurrences(_ word: String, in text: String, before end: String.Index) -> Int
  {
    var count = 0
    var start = text.startIndex
    while start < end,
      let found = text.range(of: word, options: .caseInsensitive, range: start..<text.endIndex),
      found.lowerBound < end
    {
      count += 1
      start = text.index(after: found.lowerBound)
    }
    return count
  }

  static func window(_ text: String, around offset: Int, limit: Int) -> (String, Int) {
    let units = text.utf16.count
    if units <= limit { return (text, 0) }
    let room = limit - 2
    let start = min(max(0, offset - room / 4), units - room)
    let first = String.Index(utf16Offset: start, in: text)
    let last = String.Index(utf16Offset: start + room, in: text)
    let lower = text.indices.first(where: { $0 >= first }) ?? text.endIndex
    let upper =
      last == text.endIndex
      ? text.endIndex : text.indices.last(where: { $0 <= last }) ?? text.startIndex
    guard lower < upper else { return ("", 0) }
    let part =
      (start > 0 ? "…" : "") + String(text[lower..<upper]) + (start + room < units ? "…" : "")
    return (part, lower.utf16Offset(in: text))
  }

  init?(story: Story, paragraph index: Int, selection: String, offset: Int? = nil) {
    guard story.paragraphs.indices.contains(index) else { return nil }
    let original = story.paragraphs[index]
    let selected = selection.trimmingCharacters(in: Self.around)
    let term = Self.squash(selected)
    guard !term.isEmpty, term.utf16.count <= 200 else { return nil }
    let match: Range<String.Index>?
    if let offset {
      guard offset >= 0, offset <= original.utf16.count,
        selection.utf16.count <= original.utf16.count - offset,
        let range = Range(NSRange(location: offset, length: selection.utf16.count), in: original),
        original[range] == selection
      else { return nil }
      match = original.range(of: selected, range: range)
    } else {
      match = original.range(of: selected, options: .caseInsensitive)
    }
    guard let match else { return nil }
    let text = Self.squash(original)
    let prefix = Self.squash(String(original[..<match.lowerBound]))
    let location = prefix.utf16.count
    guard
      let found = text.range(
        of: term, options: .caseInsensitive,
        range: String.Index(utf16Offset: location, in: text)..<text.endIndex)
    else { return nil }
    let tokenizer = NLTokenizer(unit: .sentence)
    tokenizer.string = text
    let range = tokenizer.tokenRange(at: found.lowerBound)
    let sentenceStart = range.contains(found.lowerBound) ? range.lowerBound : text.startIndex
    let last = tokenizer.tokenRange(at: text.index(before: found.upperBound))
    let sentenceEnd = max(last.upperBound, found.upperBound)
    let usage = String(text[sentenceStart..<sentenceEnd])
    let at = found.lowerBound.utf16Offset(in: text)
    let (bounded, start) = Self.window(text, around: at, limit: 20_000)
    let localOffset = at - sentenceStart.utf16Offset(in: text)
    let (line, lineStart) = Self.window(usage, around: localOffset, limit: 2000)
    guard !bounded.isEmpty, !line.isEmpty, start <= at else { return nil }
    let marked =
      String(text[sentenceStart..<found.lowerBound]) + "⟦" + text[found] + "⟧"
      + text[found.upperBound..<sentenceEnd]
    markedSentence = Self.window(
      String(marked), around: localOffset, limit: 2004
    ).0.trimmingCharacters(in: .whitespacesAndNewlines)
    selectionRange = NSRange(match, in: original)
    word = term
    sentence = line.trimmingCharacters(in: .whitespacesAndNewlines)
    let indent = line.prefix(while: { $0.isWhitespace }).utf16.count
    sentenceRange = NSRange(
      location: localOffset - lineStart + (lineStart > 0 ? 1 : 0) - indent,
      length: text[found].utf16.count)
    guard sentenceRange.location >= 0, Range(sentenceRange, in: sentence) != nil else { return nil }
    nativeParagraph = index
    paragraph = story.pageSource?.nativeIndices?.firstIndex(of: index) ?? index
    occurrence = Self.occurrences(term, in: text, before: found.lowerBound)
    excerpt = bounded
    contextOccurrence = Self.occurrences(
      term, in: bounded,
      before: String.Index(utf16Offset: at - start + (start > 0 ? 1 : 0), in: bounded))
  }

  func request(title: String, sync: ReaderSync?) throws -> [String: Any] {
    guard paragraph < 4000 else { throw ReaderError.invalid }
    return (sync?.scope ?? [:]).merging([
      "mode": "define",
      "title": Self.window(title, around: 0, limit: 500).0,
      "selection": word, "sentence": sentence, "occurrence": occurrence,
      "paragraphIndex": paragraph, "paragraphIndices": [paragraph],
      "paragraphs": [excerpt], "contextOccurrence": contextOccurrence,
      "history": [[String: String]](), "web": false,
    ]) { _, new in new }
  }

  static func sense(_ answer: String) -> String {
    let first =
      answer.trimmingCharacters(in: .whitespacesAndNewlines)
      .components(separatedBy: "\n\n").first ?? ""
    let plain = squash(
      first
        .replacingOccurrences(
          of: #"\[([^\]]+)\]\([^)]*\)"#, with: "$1", options: .regularExpression
        )
        .replacingOccurrences(
          of: #"[*`]|¶\s?\d+(?:\s*[–-]\s*\d+)?"#, with: "", options: .regularExpression))
    guard !plain.isEmpty else { return "" }
    let tokenizer = NLTokenizer(unit: .sentence)
    tokenizer.string = plain
    let range = tokenizer.tokenRange(at: plain.startIndex)
    return String(plain[range]).trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

struct DefinitionRecord: Codable, Equatable, Identifiable {
  let id: UUID
  let word: String
  let sentence: String
  let occurrence: Int
  let paragraph: Int
  let nativeParagraph: Int?
  let sense: String
  let date: Date
  let localOnly: Bool?

  init(context: DefinitionContext, answer: String, localOnly: Bool = false) throws {
    self.localOnly = localOnly ? true : nil
    let meaning = DefinitionContext.sense(answer)
    guard !meaning.isEmpty, meaning.utf8.count <= 65536 else { throw ReaderError.invalid }
    id = UUID()
    date = Date()
    word = context.word
    sentence = context.sentence
    nativeParagraph = context.nativeParagraph
    paragraph = context.paragraph
    occurrence = context.occurrence
    sense = meaning
  }

  func matches(_ other: DefinitionRecord) -> Bool {
    (nativeParagraph ?? paragraph) == (other.nativeParagraph ?? other.paragraph)
      && occurrence == other.occurrence && sentence == other.sentence
      && word.lowercased() == other.word.lowercased()
  }

  func fields(scope: ReaderSync) -> [String: Any] {
    var args = scope.scope
    args["word"] = word
    args["sentence"] = sentence
    args["paragraphIndex"] = paragraph
    args["occurrence"] = occurrence
    args["sense"] = sense
    return args
  }
}

extension Library {
  func recordDefinition(_ record: DefinitionRecord, for story: Story) throws {
    guard let index = stories.firstIndex(where: { $0.id == story.id }),
      stories[index].accountID == story.accountID,
      stories[index].sync?.unitKey == story.sync?.unitKey,
      story.accountID == nil || story.accountID == activeAccount
    else { throw ReaderError.changed }
    let before = stories[index].dictionaryLookups
    var records = before ?? []
    records.removeAll { $0.matches(record) && $0.localOnly == record.localOnly }
    records.append(record)
    stories[index].dictionaryLookups = records
    do {
      try persist()
    } catch {
      stories[index].dictionaryLookups = before
      throw error
    }
    onSave?()
  }
}

extension AccountReader {
  func flushDefinitions(_ id: UUID) async throws {
    guard let owner, let library, let story = library.stories.first(where: { $0.id == id }),
      story.accountID == owner, let scope = story.sync
    else { throw ReaderError.login }
    for record in story.dictionaryLookups ?? [] where record.localOnly != true {
      guard self.owner == owner, library.activeAccount == owner else { throw ReaderError.login }
      var args = record.fields(scope: scope)
      if let native = record.nativeParagraph,
        let mapped = story.pageSource?.nativeIndices?.firstIndex(of: native)
      {
        args["paragraphIndex"] = mapped
      }
      try await send("lookups:record", args)
      guard self.owner == owner,
        let index = library.stories.firstIndex(where: {
          $0.id == id && $0.accountID == owner && $0.sync?.unitKey == scope.unitKey
        })
      else { throw ReaderError.changed }
      let before = library.stories[index].dictionaryLookups
      let remaining = before?.filter { $0.id != record.id } ?? []
      library.stories[index].dictionaryLookups = remaining.isEmpty ? nil : remaining
      do { try library.persist() } catch {
        library.stories[index].dictionaryLookups = before
        throw error
      }
    }
  }
}
