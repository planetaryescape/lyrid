import UIKit

struct PassageInk: Identifiable, Codable, Equatable {
  var id = UUID()
  var remote: String?
  let paragraph: Int
  let text: String
  let offset: Int
  let kind: String
  var color: String
  var imported = false
  var sentParagraph: Int?
  var sentOccurrence: Int?
  var pieces: [Piece]?

  struct Piece: Codable, Equatable {
    let paragraph: Int
    let offset: Int
    let length: Int
  }

  var paragraphs: [Int] { pieces?.map(\.paragraph) ?? [paragraph] }

  static func chosen(_ kind: String) -> String {
    let palette = palette(kind)
    let preferred = UserDefaults.standard.string(forKey: "passageInk." + kind)
    return preferred.flatMap { palette.contains($0) ? $0 : nil } ?? palette[0]
  }

  static func palette(_ kind: String) -> [String] {
    kind == "highlight"
      ? ["yellow", "green", "blue", "pink"] : ["cobalt", "vermilion", "forest", "graphite"]
  }

  static func tint(_ name: String) -> UIColor {
    switch name {
    case "green": .systemGreen
    case "cobalt", "blue": .systemBlue
    case "pink": .systemPink
    case "purple": .systemPurple
    case "vermilion": .systemRed
    case "forest": .systemTeal
    case "graphite": .secondaryLabel
    default: .systemYellow
    }
  }

  static func matches(_ quote: String, in line: String) -> [NSRange] {
    let words = quote.split(whereSeparator: \.isWhitespace)
    guard !words.isEmpty else { return [] }
    let pattern = words.map { NSRegularExpression.escapedPattern(for: String($0)) }
      .joined(separator: "\\s+")
    guard let regex = try? NSRegularExpression(pattern: "(?=(\(pattern)))") else { return [] }
    return regex.matches(in: line, range: NSRange(line.startIndex..., in: line)).map {
      $0.range(at: 1)
    }
  }

  static func selection(_ quote: String, in line: String, occurrence: Int? = nil)
    -> Range<String.Index>?
  {
    guard !quote.isEmpty else { return nil }
    if occurrence == nil, let exact = line.range(of: quote) { return exact }
    let ranges = matches(quote, in: line)
    let index = occurrence ?? 0
    guard ranges.indices.contains(index) else { return nil }
    return Range(ranges[index], in: line)
  }

  func occurrence(in line: String) -> Int? {
    guard let span = range(in: line) else { return nil }
    return Self.matches(text, in: line).firstIndex {
      $0.location >= span.location && NSMaxRange($0) <= NSMaxRange(span)
    }
  }

  func range(in line: String) -> NSRange? {
    let original = NSRange(location: offset, length: text.utf16.count)
    if let range = Range(original, in: line), line[range] == text { return original }
    guard let found = line.range(of: text) else { return nil }
    return NSRange(found, in: line)
  }

  static func merge(_ start: [UUID: Self]?, _ now: [UUID: Self]?, _ received: [UUID: Self]?)
    -> [UUID: Self]?
  {
    guard start != now else { return received }
    var result = received ?? [:]
    for id in Set((start ?? [:]).keys).union((now ?? [:]).keys) where start?[id] != now?[id] {
      if var value = now?[id] {
        if let remote = result[id]?.remote { value.remote = remote }
        result[id] = value
      } else {
        result[id] = nil
      }
    }
    return result
  }
}

extension Story {
  func shared(_ index: Int) -> Int {
    guard let indices = pageSource?.nativeIndices else { return index }
    return indices.firstIndex(of: index)
      ?? indices.lastIndex { $0 >= 0 && $0 <= index } ?? index
  }

  func native(_ paragraph: Int?) -> Int? {
    guard let paragraph else { return nil }
    var index = paragraph
    if let indices = pageSource?.nativeIndices, indices.indices.contains(paragraph) {
      index = indices[paragraph]
    }
    return paragraphs.indices.contains(index) ? index : nil
  }

  var markedParagraphs: Set<Int> {
    marks.union((ink ?? [:]).values.flatMap(\.paragraphs))
  }

  func strokes(_ i: Int) -> [PassageInk] {
    (ink ?? [:]).values.compactMap { piece(of: $0, in: i) }.sorted {
      ($0.offset, $0.kind, $0.id.uuidString) < ($1.offset, $1.kind, $1.id.uuidString)
    }
  }

  private func piece(of ink: PassageInk, in index: Int) -> PassageInk? {
    guard let pieces = ink.pieces else { return ink.paragraph == index ? ink : nil }
    guard paragraphs.indices.contains(index),
      let piece = pieces.first(where: { $0.paragraph == index }),
      let range = Range(
        NSRange(location: piece.offset, length: piece.length), in: paragraphs[index])
    else { return nil }
    return PassageInk(
      id: ink.id, remote: ink.remote, paragraph: index, text: String(paragraphs[index][range]),
      offset: piece.offset, kind: ink.kind, color: ink.color, imported: ink.imported)
  }

  mutating func mark(_ span: PassageSpan, kind: String, color: String) {
    for index in span.start...span.end {
      mark(index, range: span.range(in: index, of: self), kind: kind, color: color)
    }
  }

  mutating func mark(_ i: Int, range: NSRange, kind: String, color: String) {
    guard paragraphs.indices.contains(i), let part = Range(range, in: paragraphs[i]),
      !part.isEmpty, NSRange(part, in: paragraphs[i]) == range
    else { return }
    let text = String(paragraphs[i][part])
    guard !text.isEmpty, text.utf16.count == range.length else { return }
    if let same = strokes(i).first(where: {
      $0.offset == range.location && $0.text == text && $0.kind == kind && !$0.imported
    }) {
      ink?[same.id]?.color = color
      return
    }
    let mark = PassageInk(
      paragraph: i, text: text, offset: range.location, kind: kind, color: color)
    if ink == nil { ink = [:] }
    ink?[mark.id] = mark
  }
}

extension AccountReader {
  func exchangeInk(
    _ story: inout Story, state: inout ReaderSync, rows: [AccountMark], removed: Set<String> = []
  ) async throws {
    var old = state.ink ?? [:]
    let interrupted = state.sendingStroke
    var result = story.ink ?? [:]
    var used = Set(state.marks.values).union(story.sync?.marks.values.map { $0 } ?? [])
    used.formUnion(old.values.compactMap(\.remote))
    used.formUnion(removed)
    if var pending = state.sendingStroke {
      if let row = rows.first(where: {
        if pending.sentOccurrence != nil { return $0.clientKey == pending.id.uuidString }
        return !used.contains($0._id) && $0.source != "reader" && $0.text == pending.text
          && $0.kind == pending.kind && $0.paragraphIndex == pending.sentParagraph
          && $0.color == pending.color
      }) {
        pending.remote = row._id
        old[pending.id] = pending
        result[pending.id]?.remote = row._id
      } else if rows.count >= 500, pending.sentOccurrence == nil {
        throw ReaderError.incompleteMarks
      }
      state.sendingStroke = nil
    }
    for (id, base) in old {
      guard let remote = base.remote else { continue }
      used.insert(remote)
      guard let row = rows.first(where: { $0._id == remote }) else {
        if rows.count < 500 {
          result[id] = nil
        } else if let local = result[id] {
          if local.color != base.color, !base.imported,
            try await !changeUnlisted(
              "highlights:setColor", ["highlightId": remote, "color": local.color])
          {
            result[id] = nil
          }
        } else if !base.imported {
          _ = try await changeUnlisted("highlights:remove", ["highlightId": remote])
        }
        continue
      }
      guard var local = result[id] else {
        if !base.imported { try await send("highlights:remove", ["highlightId": remote]) }
        continue
      }
      if local.color != base.color && !base.imported {
        if row.color != local.color {
          try await send("highlights:setColor", ["highlightId": remote, "color": local.color])
        }
      } else if let color = row.color {
        local.color = color
      }
      result[id] = local
    }
    for (id, var local) in result where old[id] == nil {
      guard let library, owner == story.accountID,
        let i = library.stories.firstIndex(where: { $0.id == story.id })
      else { throw ReaderError.login }
      let retry = interrupted?.id == id ? interrupted : nil
      let line = story.paragraphs[local.paragraph]
      let paragraph =
        retry?.sentParagraph
        ?? story.shared(local.paragraph)
      let occurrence = retry?.sentOccurrence ?? local.occurrence(in: line)
      if let existing = rows.first(where: {
        if $0.clientKey == id.uuidString { return true }
        return !used.contains($0._id) && $0.source != "reader" && $0.text == local.text
          && $0.kind == local.kind && $0.paragraphIndex == paragraph && $0.color == local.color
          && PassageInk.selection($0.text, in: line, occurrence: $0.occurrence)
            .map { NSRange($0, in: line) } == local.range(in: line)
      }) {
        if existing.color != local.color {
          try await send(
            "highlights:setColor", ["highlightId": existing._id, "color": local.color])
        }
        local.remote = existing._id
      } else {
        var args = state.scope
        args["kind"] = local.kind
        args["text"] = local.text
        args["color"] = retry?.color ?? local.color
        args["paragraphIndex"] = paragraph
        args["clientKey"] = id.uuidString
        if let occurrence { args["occurrence"] = occurrence }
        var pending = retry ?? local
        pending.sentOccurrence = occurrence
        pending.sentParagraph = paragraph
        library.stories[i].sync?.sendingStroke = pending
        try library.persist()
        let created: String = try await mutate("highlights:create", args)
        if let retry, retry.color != local.color {
          try await send("highlights:setColor", ["highlightId": created, "color": local.color])
        }
        local.remote = created
      }
      if let remote = local.remote { used.insert(remote) }
      result[id] = local
      guard owner == story.accountID,
        let i = library.stories.firstIndex(where: { $0.id == story.id })
      else { throw ReaderError.login }
      library.stories[i].sync?.sendingStroke = nil
      if library.stories[i].sync?.ink == nil { library.stories[i].sync?.ink = [:] }
      library.stories[i].sync?.ink?[id] = local
      library.stories[i].ink?[id]?.remote = local.remote
      try library.persist()
    }
    for row in rows where !used.contains(row._id) {
      let hint = story.native(row.paragraphIndex)
      let color = row.color ?? (row.kind == "highlight" ? "yellow" : "cobalt")
      if let i = story.anchor(row.text, at: hint),
        let range = PassageInk.selection(
          row.text, in: story.paragraphs[i], occurrence: row.occurrence)
      {
        let mark = PassageInk(
          remote: row._id, paragraph: i, text: String(story.paragraphs[i][range]),
          offset: NSRange(range, in: story.paragraphs[i]).location, kind: row.kind,
          color: color, imported: row.source == "reader")
        result[mark.id] = mark
      } else if let span = story.span(of: row.text, near: hint) {
        let mark = PassageInk(
          remote: row._id, paragraph: span.start, text: story.words(in: span), offset: span.from,
          kind: row.kind, color: color, imported: row.source == "reader",
          pieces: span.pieces(of: story))
        result[mark.id] = mark
      }
    }
    story.ink = result.isEmpty ? nil : result
    state.ink = result.isEmpty ? nil : result
    state.otherMarks = Set(result.values.flatMap(\.paragraphs))
  }
}
