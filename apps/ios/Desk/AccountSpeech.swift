import AVFoundation
import Foundation

struct SpeechSegment: Equatable {
  let paragraph: Int
  let text: String

  static func split(_ paragraphs: [String]) -> [Self] {
    var result: [Self] = []
    for (paragraph, line) in paragraphs.enumerated() {
      var rest = line[...]
      while !rest.isEmpty {
        let limit = result.isEmpty ? 380 : 1000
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
          if ".!?。！？".contains(ch) && size >= limit / 3 { sentence = end }
        }
        if end == rest.startIndex { end = rest.index(after: end) }
        if end < rest.endIndex { end = sentence ?? space ?? end }
        let text = rest[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { result.append(Self(paragraph: paragraph, text: text)) }
        rest = rest[end...]
      }
    }
    return result
  }
}

@MainActor final class AccountSpeech {
  struct Prepared: Decodable { let text: String }
  let segments: [SpeechSegment]
  let owner: String
  let article: String
  let account: AccountReader
  private var voice: String?
  private var audio = [Int: Data]()
  private var requests = [Int: Task<Data, Error>]()
  var cursor = 0

  init?(story: Story, account: AccountReader) {
    guard let owner = account.owner, story.accountID == owner, let article = story.sync?.article
    else { return nil }
    self.owner = owner
    self.article = article
    self.account = account
    segments = SpeechSegment.split(story.paragraphs)
    if segments.isEmpty { return nil }
  }

  func cancel() {
    for request in requests.values { request.cancel() }
    requests.removeAll()
  }

  func seek(_ paragraph: Int) {
    cancel()
    cursor = segments.firstIndex { $0.paragraph >= paragraph } ?? max(0, segments.count - 1)
    audio = audio.filter { $0.key >= cursor && $0.key <= cursor + 3 }
  }

  func load() async throws -> Data {
    guard account.owner == owner else { throw ReaderError.login }
    if voice == nil {
      let catalogue: VoiceCatalogue = try await account.query("userSettings:getSpeechVoice")
      try Task.checkCancellation()
      guard account.owner == owner else { throw ReaderError.login }
      voice = catalogue.selected
    }
    let position = cursor
    audio = audio.filter { $0.key >= position }
    let bytes = try await request(position).value
    try Task.checkCancellation()
    guard account.owner == owner, position == cursor else { throw CancellationError() }
    requests[position] = nil
    audio[position] = bytes
    if segments.indices.contains(position + 1) { _ = request(position + 1) }
    return bytes
  }

  private func request(_ position: Int) -> Task<Data, Error> {
    if let request = requests[position] { return request }
    if let data = audio[position] { return Task { data } }
    let text = segments[position].text
    let request = Task { [weak self, account, article, owner, voice] () throws -> Data in
      defer { if !Task.isCancelled { self?.requests[position] = nil } }
      guard let voice, account.owner == owner else { throw ReaderError.login }
      try Task.checkCancellation()
      let prepared: Prepared = try await account.invoke(
        "action", "narration:prepare",
        [
          "articleId": article, "text": text, "kind": "prose",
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
