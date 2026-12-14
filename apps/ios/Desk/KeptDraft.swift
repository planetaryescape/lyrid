import CryptoKit
import Foundation

struct NoteDraft: Identifiable {
  var note: AccountNote?
  var quote = ""
  var annotationId: String?
  var kept: String?

  var id: String {
    if let kept { return kept }
    if let annotationId, note == nil { return Self.key("remark:" + annotationId) }
    return Self.key(note.map { "note:" + $0._id } ?? "new:" + quote)
  }

  static func key(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
  }
}

struct KeptDraft: Codable, Equatable {
  var words: String
  var quote = ""
  var note: AccountNote?
  var annotationId: String?
  var attempt = NoteAttempt.Record()
  var date = Date()
}

extension Story {
  var unfinished: [(id: String, draft: KeptDraft)] {
    (drafts ?? [:]).sorted { $0.value.date < $1.value.date }.map { ($0.key, $0.value) }
  }

  func resuming(_ draft: NoteDraft) -> KeptDraft? { drafts?[draft.id] }

  mutating func keep(_ words: String, for draft: NoteDraft, after attempt: NoteAttempt.Record) {
    var note = draft.note
    if let quote = note?.selectedText { note?.selectedText = ownWords(quote) }
    let kept = KeptDraft(
      words: words, quote: ownWords(draft.quote), note: note, annotationId: draft.annotationId,
      attempt: attempt, date: drafts?[draft.id]?.date ?? Date())
    if drafts == nil { drafts = [:] }
    drafts?[draft.id] = kept
  }

  mutating func finish(_ draft: NoteDraft) {
    drafts?[draft.id] = nil
    if drafts?.isEmpty == true { drafts = nil }
  }

  func joining(_ others: [String: KeptDraft]?) -> [String: KeptDraft]? {
    let all = (drafts ?? [:]).merging(others ?? [:]) { mine, theirs in
      var both = theirs
      if mine.words != theirs.words { both.words = mine.words + "\n\n" + theirs.words }
      both.attempt.seen.formUnion(mine.attempt.seen)
      both.attempt.sent = mine.attempt.sent + theirs.attempt.sent
      return both
    }
    return all.isEmpty ? nil : all
  }

  private func ownWords(_ quote: String) -> String {
    scripture == nil || quote.isEmpty || place(of: quote) != nil ? quote : ""
  }
}
