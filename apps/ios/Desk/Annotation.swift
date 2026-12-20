import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct MarginKind: Codable, Equatable {
  enum Family: String { case pushback, support, connection }

  let id: String
  let type: String
  var fallacyName: String?

  private static let kinds: [String: (name: String, family: Family)] = [
    "tension": ("tension", .pushback), "fallacy": ("fallacy", .pushback),
    "assumption": ("assumption", .pushback), "unsupported": ("unsupported", .pushback),
    "other_explanation": ("other explanation", .pushback),
    "strong_point": ("strong point", .support), "crux": ("crux", .support),
    "cross_reference": ("connection", .connection), "context": ("context", .connection),
    "question": ("question", .connection),
  ]

  var family: Family? { Self.kinds[type]?.family }

  var label: String {
    guard let kind = Self.kinds[type] else { return "Note" }
    let name = kind.name.prefix(1).uppercased() + kind.name.dropFirst()
    return type == "fallacy"
      ? [name, fallacyName].compactMap { $0 }.joined(separator: " · ") : name
  }
}

struct Annotation: Codable, Equatable, Identifiable {
  let id: String
  let type: String
  var fallacyName: String?
  var articleRefId: String?
  let anchorText: String
  let content: String
  var notePath: String?
  var noteExcerpt: String?
  var paragraph: Int

  var kind: MarginKind { MarginKind(id: id, type: type, fallacyName: fallacyName) }
  var family: MarginKind.Family? { kind.family }
  var label: String { kind.label }

  var copy: AnswerThread {
    AnswerThread(
      id: "annotation:" + id, mode: .explain, annotation: kind, selection: anchorText,
      paragraph: paragraph, turns: [.answer(content)], kept: true, dirty: true)
  }

  var place: String {
    switch type {
    case "cross_reference": articleRefId == nil ? "in your notes" : "in your library"
    case "question": "for you"
    default: family?.rawValue ?? ""
    }
  }

  var invitation: String {
    if type == "question" { return "Write your reflection" }
    return family == .pushback ? "Where do you land on this?" : "Add your thoughts"
  }

  var tint: UIColor { Self.tint(family, question: type == "question") }

  static func tint(_ family: MarginKind.Family?, question: Bool) -> UIColor {
    let (light, dark): (UInt32, UInt32) =
      switch family {
      case .pushback: (0xA5492F, 0xE39A82)
      case .support: (0x4F7350, 0x9CC29C)
      case .connection: question ? (0x735A99, 0xBBA4DD) : (0x4A6683, 0x9DB8D4)
      case nil: (0x5E5751, 0xBDB3AA)
      }
    return UIColor { traits in
      UIColor(Color(hex: traits.userInterfaceStyle == .dark ? dark : light))
    }
  }

  func range(in line: String) -> NSRange? {
    PassageInk.selection(anchorText, in: line).map { NSRange($0, in: line) }
  }

  var vaultLink: URL? {
    guard let notePath else { return nil }
    var parts = URLComponents(string: "obsidian://open")
    parts?.queryItems = [URLQueryItem(name: "file", value: notePath)]
    return parts?.url
  }

  var vaultName: String? {
    notePath.map { path in
      let name = path.split(separator: "/").last.map(String.init) ?? path
      return name.hasSuffix(".md") ? String(name.dropLast(3)) : name
    }
  }
}

extension Story {
  func remarks(at index: Int) -> [Annotation] { (remarks ?? []).filter { $0.paragraph == index } }
}

struct AnnotationNote: View {
  let remark: Annotation
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Circle().fill(Color(uiColor: remark.tint)).frame(width: 6, height: 6)
          Text(remark.label).font(.caption.weight(.semibold)).foregroundStyle(DeskColor.soft)
          Text(remark.place).font(.caption).foregroundStyle(DeskColor.muted)
        }
        Text(AnswerText.inline(remark.content)).font(.system(.footnote, design: .serif))
          .foregroundStyle(DeskColor.pencil).lineLimit(4).multilineTextAlignment(.leading)
      }
      .padding(.leading, 14).frame(maxWidth: .infinity, alignment: .leading)
      .overlay(alignment: .leading) {
        Rectangle().fill(Color(uiColor: remark.tint).opacity(0.6)).frame(width: 2)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityHint("Opens this margin note")
  }
}

extension Annotation {
  func copied(from story: Story) -> (text: String, html: String) {
    func parts(_ text: String) -> [String] {
      text.trimmed.components(separatedBy: "\n\n").map(\.trimmed).filter { !$0.isEmpty }
    }
    func safe(_ text: String) -> String {
      [("&", "&amp;"), ("<", "&lt;"), (">", "&gt;"), ("\"", "&quot;")].reduce(text) {
        $0.replacingOccurrences(of: $1.0, with: $1.1)
      }
    }
    func markup(_ list: [String]) -> String {
      list.map { "<p>\(safe($0).replacingOccurrences(of: "\n", with: "<br>"))</p>" }.joined()
    }
    let address = story.url.flatMap { ["http", "https"].contains($0.scheme) ? $0 : nil }
    let title = story.title.trimmed
    let name = title.replacing(/[\[\]]/) { "\\" + $0.output }
    let link = address?.absoluteString.replacingOccurrences(of: "(", with: "%28")
      .replacingOccurrences(of: ")", with: "%29")
    let quote = parts(anchorText).map {
      $0.components(separatedBy: "\n").map { "> " + $0 }.joined(separator: "\n")
    }.joined(separator: "\n>\n")
    let source = link.map { "— [\(name)](\($0))" } ?? "— \(title)"
    let credit =
      address.map {
        "<a href=\"\(safe($0.absoluteString))\">\(safe(title))</a>"
      } ?? safe(title)
    return (
      ([quote] + parts(content) + [source]).joined(separator: "\n\n"),
      "<blockquote>\(markup(parts(anchorText)))</blockquote>\(markup(parts(content)))<p>— \(credit)</p>"
    )
  }
}

extension Story {
  var remarksInOrder: [Annotation] {
    (remarks ?? []).filter { paragraphs.indices.contains($0.paragraph) }
      .map { ($0, $0.range(in: paragraphs[$0.paragraph])?.location ?? 0) }
      .sorted { ($0.0.paragraph, $0.1) < ($1.0.paragraph, $1.1) }.map(\.0)
  }

  func remark(after last: String?, at place: Int, including here: Bool, direction: Int)
    -> Annotation?
  {
    let notes = remarksInOrder
    if let at = notes.firstIndex(where: { $0.id == last }) {
      return notes.indices.contains(at + direction) ? notes[at + direction] : nil
    }
    return direction > 0
      ? notes.first { $0.paragraph > place || here && $0.paragraph == place }
      : notes.last { $0.paragraph < place }
  }
}

struct RemarkSheet: View {
  @Binding var story: Story
  @State var remark: Annotation
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  var reveal: (Int) -> Void = { _ in }

  var body: some View {
    AnnotationSheet(story: $story, remark: remark, jump: jump, visit: visit) { next in
      remark = next
      reveal(next.paragraph)
    }.id(remark.id)
  }
}

struct AnnotationSheet: View {
  struct Reference: Decodable {
    let _id: String
    let title: String
    let estimatedReadMinutes: Double?
    let read: Bool
    var saved: Bool
  }

  @Binding var story: Story
  let remark: Annotation
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  let step: (Annotation) -> Void
  @State private var copied = false
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @State private var reference: Reference?
  @State private var replies = [AccountNote]()
  @State private var draft = ""
  @State private var busy = false
  @State private var problem: String?
  @State private var attempt = NoteAttempt()
  @State private var leaving = false
  @State private var deleting: AccountNote?
  @State private var hiding = false

  var body: some View {
    NavigationStack {
      PaperForm {
        Section {
          Text(remark.anchorText).font(.system(.body, design: .serif)).italic()
            .foregroundStyle(DeskColor.soft)
          AnswerView(text: remark.content) { paragraph in
            guard let index = story.native(paragraph) else { return }
            dismiss()
            jump(index)
          } visit: { url in
            dismiss()
            visit(url)
          }
        } header: {
          Text([remark.label, remark.place].filter { !$0.isEmpty }.joined(separator: " · "))
        }
        keeping
        if account.holds(story) { CitedPassages(text: remark.content, annotation: remark.id) }
        if let reference { library(reference) }
        if remark.noteExcerpt != nil || remark.notePath != nil { vault }
        Section(remark.type == "question" ? "Your reflection" : "Your thoughts") {
          ForEach(replies, id: \._id) { reply in
            VStack(alignment: .leading, spacing: 6) {
              Text(reply.contentPlain).font(.system(.body, design: .serif))
              Button("Delete", role: .destructive) { deleting = reply }
                .font(.subheadline).foregroundStyle(DeskColor.loud).buttonStyle(RoomyButton())
                .question(
                  "Delete this note?",
                  isPresented: Binding(
                    get: { deleting?._id == reply._id }, set: { if !$0 { deleting = nil } })
                ) {
                  Button("Delete", role: .destructive) { delete(reply) }
                  Button("Cancel", role: .cancel) {}
                }
            }
          }
          ForEach(story.queuedReplies(for: remark.id)) { queued in
            VStack(alignment: .leading, spacing: 6) {
              Text(queued.words).font(.system(.body, design: .serif))
              HStack(spacing: 12) {
                Text("Waiting to sync").font(.caption).foregroundStyle(DeskColor.muted)
                Button("Delete", role: .destructive) {
                  story.removeQueuedReply(queued.id)
                  library.save()
                }
                .font(.subheadline).foregroundStyle(DeskColor.loud).buttonStyle(RoomyButton())
              }
            }
          }
          TextField(
            remark.invitation, text: $draft, prompt: .quiet(remark.invitation), axis: .vertical
          ).lineLimit(2...10).disabled(busy)
          Button("Save", action: reply).disabled(busy || draft.trimmed.isEmpty)
          if busy {
            HStack(spacing: 8) {
              ProgressView()
              Text("Saving…").font(.subheadline).foregroundStyle(DeskColor.muted)
            }
          }
          if let problem { Problem(problem) }
        }
        Section {
          Button("Hide this note") { hiding = true }.disabled(busy)
            .question("Hide this note?", isPresented: $hiding) {
              Button("Hide it", role: .destructive, action: hide)
              Button("Cancel", role: .cancel) {}
            } message: {
              Text("It leaves this article for good. A copy you kept stays in your notes.")
            }
        }
      }
      .navigationTitle("In the margin").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem {
          Button("Done", action: close)
            .disabled(busy)
            .question("You have not saved your words.", isPresented: $leaving) {
              Button("Discard", role: .destructive, action: finish)
              Button("Keep writing", role: .cancel) {}
            }
        }
        ToolbarItemGroup(placement: .bottomBar) { steps }
      }
    }
    .keys(stepping, when: !busy && !hiding && !leaving && deleting == nil)
    .interactiveDismissDisabled(!draft.trimmed.isEmpty)
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .onAppear {
      guard let kept = story.resuming(note) else { return }
      draft = kept.words
      attempt = NoteAttempt(kept.attempt)
    }
    .onChange(of: draft) { keep() }
    .modifier(Autosave(value: draft))
    .task { await load() }
  }

  private var keeping: some View {
    Section {
      if story.keeps(remark) {
        Label("Kept in your notes", systemImage: "checkmark").foregroundStyle(DeskColor.soft)
      } else {
        Button("Keep in your notes", systemImage: "tray.and.arrow.down") {
          story.put(remark.copy)
          library.save()
        }
      }
      Button(copied ? "Copied" : "Copy this note", systemImage: copied ? "checkmark" : "doc.on.doc")
      {
        let copy = remark.copied(from: story)
        UIPasteboard.general.setItems([
          [UTType.utf8PlainText.identifier: copy.text, UTType.html.identifier: copy.html]
        ])
        Feedback.shared.tap()
        copied = true
      }
      ReadingSupport.reportRow
    }
  }

  private func close() {
    if draft.trimmed.isEmpty { finish() } else { leaving = true }
  }

  private var stepping: [KeyAction] {
    let notes = story.remarksInOrder
    let leave = KeyAction.close(close)
    guard let place = notes.firstIndex(where: { $0.id == remark.id }) else { return leave }
    let go = { (next: Int) in if notes.indices.contains(next) { step(notes[next]) } }
    return [
      KeyAction("Next note", "m") { go(place + 1) },
      KeyAction("Previous note", "m", .shift) { go(place - 1) },
    ] + leave
  }

  @ViewBuilder private var steps: some View {
    let notes = story.remarksInOrder
    if notes.count > 1, let place = notes.firstIndex(where: { $0.id == remark.id }) {
      Button("Previous note", systemImage: "chevron.up") { step(notes[place - 1]) }
        .disabled(busy || place == 0)
      Spacer()
      Text("\(place + 1) of \(notes.count)").font(.subheadline).foregroundStyle(DeskColor.muted)
        .fixedSize().accessibilityLabel("Note \(place + 1) of \(notes.count)")
      Spacer()
      Button("Next note", systemImage: "chevron.down") { step(notes[place + 1]) }
        .disabled(busy || place == notes.count - 1)
    }
  }

  private var note: NoteDraft {
    NoteDraft(quote: remark.anchorText, annotationId: remark.id)
  }

  private func keep() {
    if draft.trimmed.isEmpty {
      story.finish(note)
    } else {
      story.keep(draft, for: note, after: attempt.record)
    }
  }

  private func finish() {
    story.finish(note)
    library.save()
    dismiss()
  }

  private func library(_ reference: Reference) -> some View {
    Section("In your library") {
      VStack(alignment: .leading, spacing: 4) {
        Text(reference.title).font(.system(.body, design: .serif))
        Text(
          [
            reference.estimatedReadMinutes.map { "\(Int($0.rounded(.up))) min" },
            reference.read ? "read" : "unread",
          ].compactMap { $0 }.joined(separator: " · ")
        ).font(.caption).foregroundStyle(DeskColor.muted)
      }
      if reference.saved {
        Label("Saved", systemImage: "checkmark").foregroundStyle(DeskColor.soft)
      } else {
        Button("Save for later") {
          run("Couldn’t save that. Try again.") {
            try await account.send("savedArticles:save", ["articleId": reference._id])
            self.reference?.saved = true
          }
        }.disabled(busy)
      }
    }
  }

  private var vault: some View {
    Section("From your notes") {
      if let excerpt = remark.noteExcerpt {
        Text(excerpt).font(.system(.callout, design: .serif)).italic()
      }
      if let link = remark.vaultLink, let name = remark.vaultName {
        Link(name, destination: link)
      }
    }
  }

  private func load() async {
    replies = (story.sync?.noteRows ?? []).filter { $0.annotationId == remark.id }
    guard account.canAnswer(story) else { return }
    try? await account.send("annotations:markViewed", ["annotationId": remark.id])
    if remark.articleRefId != nil {
      reference = try? await account.query(
        "annotations:referencedArticle", ["annotationId": remark.id])
    }
    await refreshReplies()
  }

  private func refreshReplies() async {
    let notes: [AccountNote]? = try? await account.query(
      "userNotes:listByArticle", story.sync?.scope ?? [:])
    guard let notes else { return }
    let mine = Set((story.sync?.noteIDs ?? [:]).values)
    story.sync?.noteRows = notes.filter { !mine.contains($0._id) }
    story = story.holdingOnlyItsOwnWords()
    library.save()
    replies = notes.filter { $0.annotationId == remark.id }
  }

  private func reply() {
    let words = draft.trimmed
    let isOfflineError: (Error) -> Bool = {
      $0 as? ReaderError == .unreachable || $0 is URLError
    }
    let enqueue = {
      story.queueReply(words, on: remark)
      story.finish(note)
      self.attempt = NoteAttempt()
      draft = ""
      library.save()
      account.queueSync()
    }
    if story.sync != nil && (account.owner == nil || account.away) {
      enqueue()
      return
    }
    run("Couldn’t save your reflection. Your words are still here.") {
      guard account.owner != nil else { throw ReaderError.login }
      var args = story.sync?.scope ?? [:]
      args["selectedText"] = remark.anchorText
      args["annotationId"] = remark.id
      args["content"] = NoteMarkup.html(words)
      args["contentPlain"] = NoteMarkup.plain(words)
      let attempt = attempt
      attempt.saving = {
        keep()
        library.save()
      }
      defer { attempt.saving = {} }
      do { _ = try await account.createNote(args, after: attempt) } catch {
        if story.sync != nil, isOfflineError(error) {
          enqueue()
          return
        }
        keep()
        throw error
      }
      self.attempt = NoteAttempt()
      draft = ""
      await refreshReplies()
    }
  }

  private func delete(_ reply: AccountNote) {
    run("Couldn’t delete that. Try again.") {
      try await account.send("userNotes:remove", ["noteId": reply._id])
      replies.removeAll { $0._id == reply._id }
      story.sync?.noteRows?.removeAll { $0._id == reply._id }
    }
  }

  private func hide() {
    let enqueue = {
      story.queueHide(remark: remark.id)
      library.save()
      account.queueSync()
      dismiss()
    }
    if story.sync != nil && (account.owner == nil || account.away) {
      enqueue()
      return
    }
    run("Couldn’t hide this note. Try again.") {
      do {
        try await account.send("annotations:markDismissed", ["annotationId": remark.id])
      } catch {
        if story.sync != nil, error as? ReaderError == .unreachable || error is URLError {
          enqueue()
          return
        }
        throw error
      }
      story.remarks?.removeAll { $0.id == remark.id }
      library.save()
      dismiss()
    }
  }

  private func run(_ failure: String, _ work: @escaping () async throws -> Void) {
    guard !busy else { return }
    busy = true
    problem = nil
    Task {
      defer { busy = false }
      do { try await work() } catch { problem = error.told(failure) }
    }
  }
}
