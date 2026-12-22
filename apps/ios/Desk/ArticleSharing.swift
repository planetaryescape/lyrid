import SwiftUI

enum ShareLevel: String, CaseIterable, Identifiable {
  case everything, margin, text

  var id: String { rawValue }

  var title: String {
    switch self {
    case .everything: "With your notes"
    case .margin: "Without your notes"
    case .text: "No notes"
    }
  }

  var detail: String {
    switch self {
    case .everything:
      "Lyrid’s margin notes and summary, and your highlights, notes, kept answers and reflection."
    case .margin: "Lyrid’s margin notes and summary, and nothing you wrote."
    case .text: "No notes, highlights or summary."
    }
  }
}

struct ShareLinks: Decodable, Equatable {
  struct Link: Decodable, Equatable {
    let token: String
    let fullText, takenDown: Bool
  }

  enum Kind: String, Decodable { case article, book, passage }

  let kind: Kind
  let everything, margin, text: Link?

  var takenDown: Bool { [everything, margin, text].contains { $0?.takenDown == true } }
  var levels: [ShareLevel] { ShareLevel.allCases.filter { kind != .book || $0 != .text } }

  func link(_ level: ShareLevel) -> Link? {
    switch level {
    case .everything: everything
    case .margin: margin
    case .text: text
    }
  }
}

extension Story {
  var canBeShared: Bool { accountID != nil && sync != nil }
}

struct UncheckedNote: Decodable, Equatable, Identifiable {
  let _id: String
  let type: String
  let fallacyName: String?
  let anchorText: String
  let content: String
  var okToShare: Bool

  var id: String { _id }
  var label: String { MarginKind(id: _id, type: type, fallacyName: fallacyName).label }
}

struct UncheckedQuestion: Decodable, Equatable {
  let question: String
  var okToShare: Bool
}

struct ShareState: Equatable {
  var links: ShareLinks?
  var notes = [UncheckedNote]()
  var question: UncheckedQuestion?
}

extension AccountReader {
  func shareState(of article: String) async throws -> ShareState {
    let owner = owner
    let links: Found<ShareLinks> = try await query("shares:links", ["articleId": article])
    let question: Found<UncheckedQuestion> = try await query(
      "shares:uncheckedQuestion", ["articleId": article])
    var notes = [UncheckedNote]()
    var cursor: String?
    repeat {
      let page: PagedEntries<UncheckedNote> = try await query(
        "shares:unchecked",
        [
          "articleId": article,
          "paginationOpts": ["numItems": 50, "cursor": cursor as Any? ?? NSNull()],
        ])
      notes += page.page
      cursor = page.isDone ? nil : page.continueCursor
    } while cursor != nil
    guard self.owner == owner else { throw ReaderError.login }
    return ShareState(links: links.value, notes: notes, question: question.value)
  }

  func shareLink(to article: String, at level: ShareLevel, fullText: Bool) async throws {
    let _: String = try await mutate(
      "shares:create", ["articleId": article, "level": level.rawValue, "fullText": fullText])
  }

  func stopSharing(_ article: String, at level: ShareLevel) async throws {
    try await send("shares:stop", ["articleId": article, "level": level.rawValue])
  }

  func allow(_ allowed: Bool, notes: [String], question: Bool, in article: String) async throws {
    try await send(
      "shares:allow",
      ["articleId": article, "noteIds": notes, "question": question, "okToShare": allowed])
  }

  func sharedPage(_ token: String) -> URL {
    server.root.appending(path: "shared").appending(path: token)
  }
}

struct ArticleSharing: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  let story: Story
  @State private var state: ShareState?
  @State private var level = ShareLevel.margin
  @State private var owned = false
  @State private var busy = false
  @State private var loadProblem: String?
  @State private var problem: String?

  private var article: String { story.sync?.article ?? "" }
  private var older: Int { (state?.notes.count ?? 0) + (asksQuestion ? 1 : 0) }
  private var included: Int {
    (state?.notes.count { $0.okToShare } ?? 0)
      + (asksQuestion && state?.question?.okToShare == true ? 1 : 0)
  }
  private var asksQuestion: Bool { level == .everything && state?.question != nil }

  var body: some View {
    NavigationStack {
      PaperForm {
        if let state {
          if let links = state.links, !links.takenDown {
            choices(links)
          } else {
            Section {
              Text(
                state.links == nil
                  ? "This article has no text to share yet."
                  : "The person who runs this site took the shared page down, so its links are off."
              )
            }
          }
        } else if let loadProblem {
          Section {
            RetryRow(message: loadProblem) {
              account.reconnect()
              Task { await load() }
            }
          }
        } else {
          Section { ProgressView("Checking your links…") }
        }
      }
      .navigationTitle("Share").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .escape { dismiss() }
      .task(id: account.owner) { await load() }
    }
    .presentationBackground(DeskColor.page)
  }

  @ViewBuilder private func choices(_ links: ShareLinks) -> some View {
    let link = links.link(level)
    Section {
      ForEach(links.levels) { option in
        Button {
          level = option
          owned = links.link(option)?.fullText ?? false
          problem = nil
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: option == level ? "checkmark.circle.fill" : "circle")
              .foregroundStyle(DeskColor.muted)
            VStack(alignment: .leading, spacing: 3) {
              Text(option.title + (links.link(option) == nil ? "" : " · link on"))
                .foregroundStyle(DeskColor.ink)
              Text(option.detail).font(.footnote).foregroundStyle(DeskColor.muted)
            }
          }
        }
        .accessibilityAddTraits(option == level ? .isSelected : [])
      }
    } footer: {
      Text(reach(links.kind)).foregroundStyle(DeskColor.muted)
    }
    .disabled(busy)
    if links.kind == .article {
      Section {
        Toggle(
          "I wrote this, or I have permission to republish it",
          isOn: Binding(get: { owned }, set: { republish($0, link) }))
      } footer: {
        Text(
          owned
            ? "The link shows the full text."
            : "The link shows the opening and sends people to the original for the rest."
        ).foregroundStyle(DeskColor.muted)
      }
      .disabled(busy)
    }
    if level != .text, older > 0 {
      Section {
        NavigationLink("\(included) of \(older) older \(older == 1 ? "note" : "notes") included") {
          olderNotes
        }
      }
    }
    Section {
      if let link {
        let page = account.sharedPage(link.token)
        ShareLink(item: page) { Label("Share link", systemImage: "square.and.arrow.up") }
        Button("Copy link", systemImage: "link") {
          UIPasteboard.general.url = page
          AccessibilityNotification.Announcement("Link copied").post()
        }
        Button("Turn link off", role: .destructive) {
          change("Couldn’t turn the link off. Try again.") {
            try await account.stopSharing(article, at: level)
          }
        }.foregroundStyle(DeskColor.loud)
      } else {
        Button(busy ? "Creating link…" : "Create link") {
          change("Couldn’t make the link. Try again.") {
            try await account.shareLink(to: article, at: level, fullText: owned)
          }
        }
      }
      if let problem { Problem(problem) }
    }
    .disabled(busy)
  }

  private var olderNotes: some View {
    PaperForm {
      Section {
        ForEach(state?.notes ?? []) { note in
          Toggle(isOn: checked(note.okToShare, notes: [note._id])) {
            VStack(alignment: .leading, spacing: 4) {
              Text("\(note.label) · “\(note.anchorText)”").font(.footnote)
                .foregroundStyle(DeskColor.muted)
              Text(note.content)
            }
          }
        }
        if asksQuestion, let question = state?.question {
          Toggle(isOn: checked(question.okToShare, notes: [])) {
            VStack(alignment: .leading, spacing: 4) {
              Text("Reflection question").font(.footnote).foregroundStyle(DeskColor.muted)
              Text(question.question)
            }
          }
        }
      } footer: {
        Text(
          "These can quote your other notes or name other articles you have. Read a note, then turn it on to include it in every link to this article."
        ).foregroundStyle(DeskColor.muted)
      }
      .disabled(busy)
      if let problem { Section { Problem(problem) } }
    }
    .navigationTitle("Older notes").navigationBarTitleDisplayMode(.inline)
  }

  private func reach(_ kind: ShareLinks.Kind) -> String {
    let base =
      "Anyone with the link can read it without an account. The link shows later changes too, until you turn it off."
    switch kind {
    case .article: return base
    case .passage:
      return base + " It shows the whole passage, in the World English Bible."
    case .book:
      return base + " It shows notes and short quotes, never the text of the book."
    }
  }

  private func checked(_ value: Bool, notes: [String]) -> Binding<Bool> {
    Binding(
      get: { value },
      set: { allowed in
        change("Couldn’t change this note. Try again.") {
          try await account.allow(allowed, notes: notes, question: notes.isEmpty, in: article)
        }
      })
  }

  private func republish(_ value: Bool, _ link: ShareLinks.Link?) {
    owned = value
    guard link != nil else { return }
    change("Couldn’t change the link. Try again.") {
      try await account.shareLink(to: article, at: level, fullText: value)
    }
  }

  private func change(_ fallback: String, _ work: @escaping () async throws -> Void) {
    guard !busy else { return }
    busy = true
    problem = nil
    Task {
      defer { busy = false }
      do {
        guard account.owner == story.accountID else { throw ReaderError.unreachable }
        try await work()
        state = try await account.shareState(of: article)
      } catch { problem = said(error, fallback) }
      if let link = state?.links?.link(level) { owned = link.fullText }
    }
  }

  private func load() async {
    guard state == nil else { return }
    loadProblem = nil
    guard let owner = account.owner, owner == story.accountID else {
      loadProblem = account.signedOut ? "Sign in to share this." : "Reconnect to share this."
      return
    }
    do {
      let loaded = try await account.shareState(of: article)
      owned = loaded.links?.link(level)?.fullText ?? false
      state = loaded
    } catch {
      if !Task.isCancelled { loadProblem = said(error, "Couldn’t check your links. Try again.") }
    }
  }

  private func said(_ error: Error, _ fallback: String) -> String {
    if error as? ReaderError == .unreachable || error is URLError {
      return "Reconnect to share this."
    }
    return error.told(fallback)
  }
}
