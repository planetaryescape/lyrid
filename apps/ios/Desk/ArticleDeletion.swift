import SwiftUI

struct DeletionPreview: Decodable, Equatable {
  let highlights, userNotes, companionThreads, impressions, reflections: Int
  let partial, fromFeed, inReader: Bool

  func marks(unsent: Int) -> String? {
    if partial {
      return
        "This also deletes all your highlights, notes, saved answers, rating and reflections in it."
    }
    let marks =
      [
        (highlights, "highlight"), (userNotes, "note"), (companionThreads, "saved answer"),
        (reflections, "reflection"),
      ].filter { $0.0 > 0 }.map { "\($0.0) \($0.1)\($0.0 == 1 ? "" : "s")" }
      + (impressions > 0 ? ["your rating and comments"] : [])
    if !marks.isEmpty { return "This also deletes \(Self.list(marks))." }
    return unsent > 0 ? nil : "You have no highlights or notes in it."
  }

  var sources: String? {
    let from = (fromFeed ? ["your feeds"] : []) + (inReader ? ["Readwise Reader"] : [])
    guard !from.isEmpty else { return nil }
    let kept = inReader ? "The copy in Readwise Reader stays, with its highlights. " : ""
    return
      "\(kept)Lyrid won’t add it again from \(Self.list(from)). You can still add its link yourself."
  }

  private static func list(_ words: [String]) -> String {
    words.formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
  }
}

extension Story {
  var canBeDeleted: Bool { accountID != nil && sync != nil && scripture == nil }

  func copies(_ article: String, for owner: String) -> Bool {
    accountID == owner && remoteID.map { OfflineCopies.part($0).article } == article
  }

  var unsentChanges: Int {
    let base = sync ?? ReaderSync(article: "")
    func changed<Key, Value: Equatable>(_ now: [Key: Value]?, _ then: [Key: Value]?) -> Int {
      Set((now ?? [:]).keys).union((then ?? [:]).keys).count { now?[$0] != then?[$0] }
    }
    let words = changed(notes, base.notes) + changed(keptAnswers, base.answers)
    let strokes = changed(ink, base.ink) + marks.symmetricDifference(base.marks.keys).count
    let threads =
      keptThreads.count { $0.remoteID == nil || $0.dirty } + (base.droppedThreads?.count ?? 0)
    let margin = (base.queuedReplies?.count ?? 0) + (base.hiddenRemarks?.count ?? 0)
    let single = [
      reflection != base.reflection, response != base.response, rating != base.rating,
      (impressions ?? []) != (base.impressions ?? []), favorite != base.favorite,
      (saved ?? false) != base.saved, finished != base.finished,
    ].count { $0 }
    return words + strokes + threads + margin + single + (drafts?.count ?? 0)
  }
}

extension AccountReader {
  func sendChanges(in article: String) async {
    guard let owner, let library else { return }
    for story in library.stories
    where story.copies(article, for: owner) && story.sync?.pending(story) == true {
      try? await reconcile(story.id, refresh: false)
    }
  }

  func delete(_ article: String) async throws {
    guard let owner, let library else { throw ReaderError.login }
    let copies = Set(library.stories.filter { $0.copies(article, for: owner) }.map(\.id))
    guard inFlight.isDisjoint(with: copies) else { throw ShelfAction.Busy() }
    inFlight.formUnion(copies)
    defer {
      inFlight.subtract(copies)
      if anotherPass { queueSync() }
    }
    do {
      try await send("articles:remove", ["articleId": article])
    } catch {
      guard await isGone(article) else { throw error }
    }
    BookDownloads.shared.cancel(article)
    deletedArticles.insert(article)
    do {
      try await library.erase(article, for: owner)
    } catch {
      library.message =
        "The article is deleted from your account, but this device couldn’t remove its copy. "
        + error.plain
    }
  }

  private func isGone(_ article: String) async -> Bool {
    do {
      try await stillHeld(["articleId": article])
      return false
    } catch { return error as? ReaderError == .gone }
  }
}

struct ArticleDeletion: View {
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  let story: Story
  let deleted: () -> Void
  @State private var preview: DeletionPreview?
  @State private var checked = false
  @State private var unsent = 0
  @State private var deleting = false
  @State private var loadProblem: String?
  @State private var problem: String?

  private var article: String { story.sync?.article ?? "" }
  private var kind: String { story.sync?.unit == nil ? "article" : "book" }
  private var reconnect: String { "Reconnect to delete this \(kind)." }

  var body: some View {
    NavigationStack {
      PaperForm {
        Section {
          Text("Delete “\(story.title)”?").font(.system(.title2, design: .serif))
            .accessibilityAddTraits(.isHeader)
          if checked {
            Text(facts).fixedSize(horizontal: false, vertical: true)
          } else if let loadProblem {
            RetryRow(message: loadProblem) {
              account.reconnect()
              Task { await load() }
            }
          } else {
            ProgressView("Checking what you saved in it…")
          }
        }
        if checked {
          Section {
            Button(
              deleting ? "Deleting…" : "Delete \(kind)", role: .destructive, action: remove
            ).foregroundStyle(DeskColor.loud)
            if let problem { Problem(problem) }
          }
        }
      }
      .disabled(deleting)
      .navigationTitle("Delete \(kind)").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Keep", role: .cancel) { dismiss() }.disabled(deleting)
        }
      }
      .escape { if !deleting { dismiss() } }
      .task(id: account.owner) { await load() }
    }
    .presentationBackground(DeskColor.page)
    .interactiveDismissDisabled(deleting)
  }

  private var facts: String {
    let waiting =
      switch unsent {
      case 0: nil as String?
      case 1: "1 change on this device was not sent yet. It is deleted too."
      default: "\(unsent) changes on this device were not sent yet. They are deleted too."
      }
    guard let preview else {
      return [
        "This \(kind) is no longer in your library. This permanently deletes the copy on this device. You can’t undo it.",
        waiting,
      ].compactMap(\.self).joined(separator: "\n\n")
    }
    return [
      "This permanently deletes the \(kind) from your library. You can’t undo it.",
      preview.marks(unsent: unsent), waiting,
      ["Your reading time and the words you looked up stay.", preview.sources]
        .compactMap(\.self).joined(separator: " "),
    ].compactMap(\.self).joined(separator: "\n\n")
  }

  private func load() async {
    guard !deleting, !checked else { return }
    loadProblem = nil
    guard let owner = account.owner, owner == story.accountID else {
      loadProblem = account.signedOut ? "Sign in to delete this \(kind)." : reconnect
      return
    }
    await account.sendChanges(in: article)
    do {
      let found: Found<DeletionPreview> = try await account.query(
        "articles:deletionPreview", ["articleId": article])
      guard account.owner == owner else { return }
      preview = found.value
      unsent = library.held(article, for: owner).reduce(0) { $0 + $1.unsentChanges }
      checked = true
    } catch {
      if !Task.isCancelled {
        loadProblem = said(error, "Couldn’t check what you saved in it. Try again.")
      }
    }
  }

  private func remove() {
    guard !deleting else { return }
    guard account.owner == story.accountID else {
      problem = account.signedOut ? "Sign in to delete this \(kind)." : reconnect
      return
    }
    deleting = true
    problem = nil
    Task {
      defer { deleting = false }
      do {
        try await account.delete(article)
        AccessibilityNotification.Announcement("Deleted “\(story.title)”").post()
        deleted()
      } catch { problem = said(error, "Couldn’t delete this \(kind). Try again.") }
    }
  }

  private func said(_ error: Error, _ fallback: String) -> String {
    if error as? ReaderError == .unreachable || error is URLError { return reconnect }
    return error is ShelfAction.Busy ? error.plain : error.told(fallback)
  }
}
