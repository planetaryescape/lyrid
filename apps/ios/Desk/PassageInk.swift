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

  static func selection(_ quote: String, in line: String) -> Range<String.Index>? {
    guard !quote.isEmpty else { return nil }
    if let exact = line.range(of: quote) { return exact }
    let words = quote.split(whereSeparator: \.isWhitespace)
    guard !words.isEmpty else { return nil }
    let pattern = words.map { NSRegularExpression.escapedPattern(for: String($0)) }
      .joined(separator: "\\s+")
    return line.range(of: pattern, options: .regularExpression)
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
  var markedParagraphs: Set<Int> {
    marks.union((ink ?? [:]).values.map(\.paragraph))
  }

  func strokes(_ i: Int) -> [PassageInk] {
    (ink ?? [:]).values.filter { $0.paragraph == i }.sorted {
      ($0.offset, $0.kind, $0.id.uuidString) < ($1.offset, $1.kind, $1.id.uuidString)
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
  func exchangeInk(_ story: inout Story, state: inout ReaderSync, rows: [AccountMark]) async throws
  {
    var old = state.ink ?? [:]
    var result = story.ink ?? [:]
    var used = Set(state.marks.values).union(story.sync?.marks.values.map { $0 } ?? [])
    used.formUnion(old.values.compactMap(\.remote))
    if var pending = state.sendingStroke {
      if let row = rows.first(where: {
        !used.contains($0._id) && $0.source != "reader" && $0.text == pending.text
          && $0.kind == pending.kind && $0.paragraphIndex == pending.sentParagraph
          && $0.color == pending.color
      }) {
        pending.remote = row._id
        old[pending.id] = pending
        result[pending.id]?.remote = row._id
      } else if rows.count >= 500 {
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
        } else if result[id] != base {
          throw ReaderError.incompleteMarks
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
      let paragraph =
        story.pageSource?.nativeIndices?.firstIndex(of: local.paragraph) ?? local.paragraph
      if let existing = rows.first(where: {
        !used.contains($0._id) && $0.source != "reader" && $0.text == local.text
          && $0.kind == local.kind && $0.paragraphIndex == paragraph && $0.color == local.color
      }) {
        local.remote = existing._id
      } else {
        var args = state.scope
        args["kind"] = local.kind
        args["text"] = local.text
        args["color"] = local.color
        args["paragraphIndex"] = paragraph
        var pending = local
        pending.sentParagraph = paragraph
        library.stories[i].sync?.sendingStroke = pending
        try library.persist()
        let created: String = try await mutate("highlights:create", args)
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
      let indices = story.pageSource?.nativeIndices
      let hint = row.paragraphIndex.map { p in
        indices?.indices.contains(p) == true ? indices?[p] ?? p : p
      }
      guard let i = story.anchor(row.text, at: hint),
        let range = PassageInk.selection(row.text, in: story.paragraphs[i])
      else { continue }
      let mark = PassageInk(
        remote: row._id, paragraph: i, text: String(story.paragraphs[i][range]),
        offset: NSRange(range, in: story.paragraphs[i]).location, kind: row.kind,
        color: row.color ?? (row.kind == "highlight" ? "yellow" : "cobalt"),
        imported: row.source == "reader")
      result[mark.id] = mark
    }
    story.ink = result.isEmpty ? nil : result
    state.ink = result.isEmpty ? nil : result
    state.otherMarks = Set(result.values.map(\.paragraph))
  }
}
