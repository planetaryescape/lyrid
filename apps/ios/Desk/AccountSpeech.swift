import AVFoundation
import Foundation
import NaturalLanguage

struct SpeechSegment: Equatable {
  let paragraph: Int
  let text: String
  var kind = "prose"
  var range: NSRange?

  static func split(_ paragraphs: [String], looks: [Int: LineLook]? = nil, limit: Int = 1000)
    -> [Self]
  {
    var result: [Self] = []
    func add(_ line: String, _ paragraph: Int, _ kind: String) {
      var rest = line[...]
      var offset = 0
      while !rest.isEmpty {
        let part = head(rest, limit: result.isEmpty ? min(limit, 380) : limit)
        let text = part.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
          let start = part.prefix(while: { $0.isWhitespace }).utf16.count
          let range = NSRange(location: offset + start, length: text.utf16.count)
          result.append(
            Self(paragraph: paragraph, text: text, kind: kind, range: kind == "image" ? nil : range)
          )
        }
        offset += part.utf16.count
        rest = rest[part.endIndex...]
      }
    }
    for (paragraph, line) in paragraphs.enumerated() {
      let look = looks?[paragraph]
      let nearby = paragraphs[max(0, paragraph - 1)...min(paragraphs.count - 1, paragraph + 1)]
      func describe(_ pictures: [LineLook.Picture]?) {
        for words in (pictures ?? []).map(\.words.trimmed)
        where !words.isEmpty && !nearby.contains(words) {
          add("Image description provided by the source: \(words)", paragraph, "image")
        }
      }
      describe(look?.before)
      add(line, paragraph, look?.block.spoken ?? "prose")
      describe(look?.after)
    }
    return result
  }

  var sentences: [NSRange] {
    guard let range else { return [] }
    let tokenizer = NLTokenizer(unit: .sentence)
    tokenizer.string = text
    let pieces = tokenizer.tokens(for: text.startIndex..<text.endIndex).map {
      let part = NSRange($0, in: text)
      return NSRange(location: range.location + part.location, length: part.length)
    }
    return pieces.isEmpty ? [range] : pieces
  }

  var opening: String {
    Self.head(text[...], limit: 380).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func head(_ rest: Substring, limit: Int) -> Substring {
    var end = rest.startIndex
    var sentence: String.Index?
    var space: String.Index?
    var size = 0
    while end < rest.endIndex {
      let ch = rest[end]
      size += ch.utf16.count
      if size > limit { break }
      end = rest.index(after: end)
      if ch.isWhitespace { space = end }
      if size >= limit / 3 {
        let boundary = end == rest.endIndex || rest[end].isWhitespace
        if "。！？".contains(ch) || (boundary && ".!?".contains(ch)) { sentence = end }
      }
    }
    if end == rest.startIndex { end = rest.index(after: end) }
    if end < rest.endIndex { end = sentence ?? space ?? end }
    return rest[..<end]
  }
}

extension LineLook.Block {
  var spoken: String {
    switch self {
    case .heading: "heading"
    case .item: "list"
    case .cell: "table"
    case .code: "code"
    case .body, .quote, .caption: "prose"
    }
  }
}

@MainActor final class AccountSpeech: RecordedSpeech {
  struct Prepared: Decodable { let text: String }
  private static let ahead = 4
  private static let tries = 3
  let segments: [SpeechSegment]
  let owner: String
  let article: String
  let account: AccountReader
  private(set) var voiceName: String?
  private var voice: String?
  private var audio = [Int: Data]()
  private var requests = [Int: Task<Data, Error>]()
  private var filling: Task<Void, Never>?
  var cursor = 0

  init?(story: Story, account: AccountReader) {
    guard let owner = account.owner, story.accountID == owner, let article = story.sync?.article
    else { return nil }
    self.owner = owner
    self.article = article
    self.account = account
    segments = SpeechSegment.split(story.paragraphs, looks: story.looks)
    if segments.isEmpty { return nil }
  }

  func cancel() {
    filling?.cancel()
    filling = nil
    for request in requests.values { request.cancel() }
    requests.removeAll()
  }

  func seek(_ paragraph: Int) {
    cancel()
    cursor = segments.firstIndex { $0.paragraph >= paragraph } ?? max(0, segments.count - 1)
    audio = audio.filter { $0.key >= cursor && $0.key <= cursor + Self.ahead }
  }

  func load() async throws -> Data {
    let position = cursor
    var attempt = 1
    while true {
      do {
        let bytes = try await clip(position)
        fill(after: position)
        return bytes
      } catch {
        try Task.checkCancellation()
        guard attempt < Self.tries, !(error is CancellationError),
          error as? ReaderError != .login, error as? ReaderError != .companion, position == cursor
        else { throw error }
        try await Task.sleep(for: .milliseconds(400 * attempt))
        attempt += 1
      }
    }
  }

  func resumeBuffer() {
    if audio[cursor] != nil { fill(after: cursor) }
  }

  private func fill(after position: Int) {
    filling?.cancel()
    filling = Task { [weak self] in
      for next in (position + 1)..<(position + 1 + Self.ahead) {
        guard let self, !Task.isCancelled, self.segments.indices.contains(next) else { return }
        do { _ = try await self.request(next).value } catch { return }
      }
    }
  }

  private func clip(_ position: Int) async throws -> Data {
    guard account.owner == owner else { throw ReaderError.login }
    if voice == nil {
      let catalogue: VoiceCatalogue = try await account.query("userSettings:getSpeechVoice")
      try Task.checkCancellation()
      guard account.owner == owner else { throw ReaderError.login }
      if catalogue.current?.available == false { throw ReaderError.companion }
      voice = catalogue.selected
      voiceName = catalogue.current?.name
    }
    audio = audio.filter { $0.key >= position }
    let bytes = try await request(position).value
    try Task.checkCancellation()
    guard account.owner == owner, position == cursor else { throw CancellationError() }
    requests[position] = nil
    audio[position] = bytes
    return bytes
  }

  private func request(_ position: Int) -> Task<Data, Error> {
    if let request = requests[position] { return request }
    if let data = audio[position] { return Task { data } }
    let segment = segments[position]
    let request = Task { [weak self, account, article, owner, voice] () throws -> Data in
      defer { if !Task.isCancelled { self?.requests[position] = nil } }
      guard let voice, account.owner == owner else { throw ReaderError.login }
      try Task.checkCancellation()
      let prepared: Prepared = try await account.invoke(
        "action", "narration:prepare",
        [
          "articleId": article, "text": segment.text, "kind": segment.kind,
        ])
      try Task.checkCancellation()
      guard account.owner == owner else { throw ReaderError.login }
      let data: Data = try await account.invoke(
        "action", "speech:clip",
        [
          "articleId": article, "text": prepared.text, "voice": voice,
        ])
      try Task.checkCancellation()
      guard account.owner == owner else { throw ReaderError.login }
      self?.audio[position] = data
      return data
    }
    requests[position] = request
    return request
  }
}
