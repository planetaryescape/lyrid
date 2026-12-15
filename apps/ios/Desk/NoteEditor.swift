import SwiftUI

@MainActor final class NoteAttempt {
  struct Record: Codable, Equatable {
    struct Sent: Codable, Equatable {
      let words: String
      let content: String
    }

    var id = UUID()
    var seen = Set<String>()
    var sent = [Sent]()
  }

  private(set) var record: Record
  var saving: () -> Void = {}
  let resumed: Bool

  nonisolated init(_ record: Record? = nil) {
    self.record = record ?? Record()
    resumed = record != nil
  }

  var sent: [Record.Sent] { record.sent }

  func record(_ content: String, for words: String? = nil, seen: Set<String>) {
    if sent.isEmpty { record.seen = seen }
    record.sent.append(Record.Sent(words: words ?? content, content: content))
    saving()
  }

  func key(on quote: String) -> String {
    record.id.uuidString + "-" + NoteDraft.key(quote)
  }

  func landed(in rows: [AccountNote], on quote: String) -> AccountNote? {
    rows.first { row in
      !record.seen.contains(row._id) && row.selectedText == quote
        && sent.contains { $0.content == row.content }
    }
  }
}

struct NoteRow: View {
  let note: AccountNote
  var quoted = false
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 6) {
        if quoted, !note.selectedText.isEmpty {
          Text(note.selectedText).font(.system(.subheadline, design: .serif)).italic()
            .foregroundStyle(DeskColor.muted).lineLimit(2)
        }
        NoteWords(note: note).multilineTextAlignment(.leading)
          .padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(MarkColor.pen).frame(width: 2) }
      }.contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityElement(children: .combine)
    .accessibilityHint("Opens your note to edit it")
  }
}

struct NoteWords: View {
  let note: AccountNote

  var body: some View {
    let text = note.content.map(NoteMarkup.text) ?? note.contentPlain
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(text.split(separator: "\n").enumerated()), id: \.offset) { _, line in
        if line.hasPrefix("```") {
          EmptyView()
        } else if let mark = line.prefixMatch(of: /^#{1,6}\s+/) {
          Text(AnswerText.inline(String(line[mark.range.upperBound...]))).font(.headline)
        } else if let mark = line.prefixMatch(of: /^>\s?/) {
          Text(AnswerText.inline(String(line[mark.range.upperBound...]))).italic()
            .foregroundStyle(DeskColor.soft)
        } else {
          Text(
            AnswerText.inline(
              String(line).replacing(/^(\s*)[-•]\s+/) { "\($0.1)•  " }
                .replacing(/(\\?)<\/?u>/) { $0.1.isEmpty ? "" : $0.0 }
                .replacing(/^(\s*)\\•/) { "\($0.1)•" }
            ))
        }
      }
    }.font(.callout)
  }
}

struct NoteEditor: View {
  @Binding var story: Story
  let draft: NoteDraft
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var selection: TextSelection?
  @State private var busy = false
  @State private var problem: String?
  @State private var deleting = false
  @State private var leaving = false
  @State private var attempt = NoteAttempt()
  @State private var start = ""
  @State private var opened: NoteDraft?
  @FocusState private var writing: Bool

  private static let tools: [(String, String, String)] = [
    ("Bold", "bold", "**"), ("Italic", "italic", "*"), ("Strikethrough", "strikethrough", "~~"),
  ]
  private static let lines: [(String, String, String)] = [
    ("Heading", "textformat.size", "# "), ("List", "list.bullet", "- "),
    ("Numbered list", "list.number", "1. "), ("Quote", "text.quote", "> "),
  ]

  private var source: NoteDraft { opened ?? draft }
  private var changed: Bool {
    text != start || (source.note != nil && !attempt.sent.isEmpty)
  }
  private var quote: String { source.note?.selectedText ?? source.quote }

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 14) {
        if !quote.isEmpty {
          Text(quote).font(.system(.subheadline, design: .serif)).italic().lineLimit(3)
            .foregroundStyle(DeskColor.soft)
        }
        if let problem { Problem(problem) }
        if busy {
          HStack(spacing: 8) {
            ProgressView()
            Text("Saving…").font(.subheadline).foregroundStyle(DeskColor.muted)
          }
        }
        TextEditor(text: $text, selection: $selection).font(.body).focused($writing)
          .scrollContentBackground(.hidden).accessibilityLabel("Your note").disabled(busy)
        HStack {
          ForEach(Self.tools, id: \.0) { title, symbol, mark in
            tool(title, symbol) { wrap(mark) }
          }
          ForEach(Self.lines, id: \.0) { title, symbol, mark in
            tool(title, symbol) { begin(mark) }
          }
        }.disabled(busy)
      }
      .padding(.horizontal, 20).padding(.vertical, 12)
      .background(DeskColor.page.ignoresSafeArea())
      .navigationTitle(draft.note == nil ? "New note" : "Your note")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { if changed { leaving = true } else { finish() } }
            .disabled(busy)
            .question(
              "Discard your changes?", isPresented: $leaving
            ) {
              Button("Discard", role: .destructive, action: finish)
              Button("Keep writing", role: .cancel) {}
            }
        }
        if draft.note != nil {
          ToolbarItem(placement: .primaryAction) {
            Button("Delete note", systemImage: "trash") { deleting = true }
              .disabled(busy)
              .question(
                "Delete this note?", isPresented: $deleting
              ) {
                Button("Delete", role: .destructive) { save(deleting: true) }
                Button("Cancel", role: .cancel) {}
              }
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") { save() }.disabled(busy || text.trimmed.isEmpty || !changed)
        }
      }
      .escape({ if !busy { if changed { leaving = true } else { finish() } } }, when: !leaving && !deleting)
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .interactiveDismissDisabled(busy || changed)
    .onAppear(perform: open)
    .onChange(of: text) { if opened != nil { keep() } }
    .modifier(Autosave(value: text))
  }

  private func open() {
    guard opened == nil else { return }
    let kept = story.resuming(draft)
    var source = draft
    if let kept {
      source.kept = draft.id
      if let content = kept.note?.content { source.note?.content = content }
      attempt = NoteAttempt(kept.attempt)
    }
    start = source.note.map { $0.content.map(NoteMarkup.text) ?? $0.contentPlain } ?? ""
    text = kept?.words ?? start
    opened = source
    writing = true
  }

  private func keep() {
    if text.trimmed.isEmpty || !changed {
      story.finish(source)
    } else {
      story.keep(text, for: source, after: attempt.record)
    }
  }

  private func finish() {
    story.finish(source)
    library.save()
    dismiss()
  }

  private func tool(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
    Button(title, systemImage: symbol, action: action).buttonStyle(RoomyIcon())
      .frame(maxWidth: .infinity)
  }

  private var chosen: Range<String.Index> {
    if case .selection(let range) = selection?.indices, range.upperBound <= text.endIndex {
      return range
    }
    return text.endIndex..<text.endIndex
  }

  private func wrap(_ mark: String) {
    let range = chosen
    let words = range.isEmpty ? "words" : String(text[range])
    let start = text.utf16.distance(from: text.startIndex, to: range.lowerBound) + mark.utf16.count
    text.replaceSubrange(range, with: mark + words + mark)
    let first = String.Index(utf16Offset: start, in: text)
    let last = String.Index(utf16Offset: start + words.utf16.count, in: text)
    selection = TextSelection(range: first..<last)
  }

  private func begin(_ mark: String) {
    let caret = chosen.lowerBound
    let line = text[..<caret].lastIndex(of: "\n").map(text.index(after:)) ?? text.startIndex
    let offset = text.utf16.distance(from: text.startIndex, to: caret) + mark.utf16.count
    text.insert(contentsOf: mark, at: line)
    selection = TextSelection(insertionPoint: String.Index(utf16Offset: offset, in: text))
  }

  private func save(deleting: Bool = false) {
    guard !busy else { return }
    busy = true
    problem = nil
    attempt.saving = {
      keep()
      library.save()
    }
    Task {
      defer {
        attempt.saving = {}
        busy = false
      }
      do {
        try await account.write(
          deleting ? nil : text, draft: source, in: story.id, after: attempt)
        finish()
      } catch {
        if !deleting { keep() }
        problem = error.told(
          deleting
            ? "Couldn’t delete the note. Try again."
            : "Couldn’t save the note. Your words are still here.")
      }
    }
  }
}

extension AccountReader {
  var seenNotes: Set<String> {
    Set(
      (library?.stories ?? []).compactMap(\.sync).flatMap { sync in
        (sync.noteRows ?? []).map(\._id) + Array(sync.noteIDs.values)
      })
  }

  func createNote(_ fields: [String: Any], after attempt: NoteAttempt) async throws -> String {
    struct Current: Decodable { let content: String }
    let content = fields["content"] as? String ?? ""
    let quote = fields["selectedText"] as? String ?? ""
    let words = fields.filter { ["content", "contentPlain"].contains($0.key) }
    let earlier = attempt.sent.map(\.content)
    if !attempt.sent.isEmpty {
      let scope = fields.filter { ["articleId", "unitIndex"].contains($0.key) }
      let rows: [AccountNote] = try await query("userNotes:listByArticle", scope)
      if let landed = attempt.landed(in: rows, on: quote) {
        if landed.content != content {
          attempt.record(content, seen: [])
          try await send(
            "userNotes:update", words.merging(["noteId": landed._id]) { word, _ in word })
        }
        return landed._id
      }
    }
    attempt.record(content, seen: seenNotes)
    let id: String = try await mutate(
      "userNotes:create", fields.merging(["clientKey": attempt.key(on: quote)]) { _, key in key })
    guard !earlier.isEmpty || attempt.resumed else { return id }
    let kept: Current? = try await query("userNotes:getBody", ["noteId": id])
    guard let kept, kept.content != content else { return id }
    guard earlier.contains(kept.content) else {
      return try await mutate("userNotes:create", fields)
    }
    try await send("userNotes:update", words.merging(["noteId": id]) { word, _ in word })
    return id
  }

  private func editNote(_ note: AccountNote, to text: String, after attempt: NoteAttempt)
    async throws -> AccountNote?
  {
    struct Current: Decodable { let content: String }
    let base = note.content ?? NoteMarkup.html(note.contentPlain)
    let words = NoteMarkup.html(text, keeping: base)
    let found: Current? = try await query("userNotes:getBody", ["noteId": note._id])
    guard let current = found?.content else { return nil }
    let start = attempt.sent.last { $0.content == current }?.words ?? base
    let content =
      current == start ? words : NoteMarkup.merged(words, since: start, with: current)
    var saved = note
    saved.content = content
    saved.contentPlain = NoteMarkup.plain(html: content)
    if current != content {
      attempt.record(content, for: words, seen: seenNotes)
      try await send(
        "userNotes:update",
        ["noteId": note._id, "content": content, "contentPlain": saved.contentPlain])
    }
    return saved
  }

  func write(
    _ text: String?, draft: NoteDraft, in id: UUID, after attempt: NoteAttempt = NoteAttempt()
  ) async throws {
    guard let owner, let library, let story = library.stories.first(where: { $0.id == id }),
      let sync = story.sync, story.accountID == owner
    else { throw ReaderError.login }
    var saved: AccountNote?
    if let text {
      if let note = draft.note { saved = try await editNote(note, to: text, after: attempt) }
      if saved == nil {
        let content = NoteMarkup.html(text, keeping: draft.note?.content)
        let plain = NoteMarkup.plain(html: content)
        let quote = draft.note?.selectedText ?? draft.quote
        var fields: [String: Any] = ["content": content, "contentPlain": plain]
        fields.merge(sync.scope) { _, scope in scope }
        fields["selectedText"] = quote
        if let remark = draft.note?.annotationId ?? draft.annotationId {
          fields["annotationId"] = remark
        }
        let created = try await createNote(fields, after: attempt)
        saved = AccountNote(
          _id: created, selectedText: quote, contentPlain: plain, content: content,
          annotationId: draft.note?.annotationId ?? draft.annotationId,
          createdAt: Date().timeIntervalSince1970 * 1000)
      }
    } else if let note = draft.note {
      try await send("userNotes:remove", ["noteId": note._id])
    }
    guard self.owner == owner, let index = library.stories.firstIndex(where: { $0.id == id })
    else { return }
    var rows = library.stories[index].sync?.noteRows ?? []
    let place = rows.firstIndex { $0._id == draft.note?._id ?? saved?._id }
    if let saved {
      if let place { rows[place] = saved } else { rows.append(saved) }
    } else if let place {
      rows.remove(at: place)
    }
    library.stories[index].sync?.noteRows = rows
    library.save()
  }
}
