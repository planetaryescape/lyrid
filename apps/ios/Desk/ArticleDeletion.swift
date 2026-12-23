import SwiftUI

struct DeletionPreview: Decodable, Equatable {
  let highlights, userNotes, companionThreads, impressions, reflections: Int
  let partial, fromFeed, inReader: Bool
  let shared: Bool?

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

  var links: String? {
    shared == true
      ? "Its share links stop working. Adding it again doesn’t bring them back." : nil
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

struct DeletionCheck: Equatable {
  let preview: DeletionPreview?
  let unsent: Int
  let words: Int
  let history: Bool

  func facts(_ kind: String) -> String {
    let waiting =
      switch unsent {
      case 0: nil as String?
      case 1: "1 change on this device was not sent yet. It is deleted too."
      default: "\(unsent) changes on this device were not sent yet. They are deleted too."
      }
    let late =
      history
      ? "Some reading time or words you looked up on this device could not be sent. They are deleted too."
      : nil
    let local =
      switch words {
      case 0: nil as String?
      case 1: "1 word you looked up is only in this device’s dictionary. It is deleted too."
      default:
        "\(words) words you looked up are only in this device’s dictionary. They are deleted too."
      }
    guard let preview else {
      return [
        "This \(kind) is no longer in your library. This permanently deletes the copy on this device. You can’t undo it.",
        waiting, late, local,
      ].compactMap(\.self).joined(separator: "\n\n")
    }
    let stays =
      history || words > 0
      ? "Reading time and looked-up words that are already in your account stay."
      : "Your reading time and the words you looked up stay."
    return [
      "This permanently deletes the \(kind) from your library. You can’t undo it.",
      preview.marks(unsent: unsent), preview.links, waiting, late, local,
      [stays, preview.sources].compactMap(\.self).joined(separator: " "),
    ].compactMap(\.self).joined(separator: "\n\n")
  }
}

extension AccountReader {
  func checkDeletion(of article: String) async throws -> DeletionCheck {
    guard let owner, let library else { throw ReaderError.login }
    let history = try await sendChanges(in: article, for: owner)
    let found: Found<DeletionPreview> = try await query(
      "articles:deletionPreview", ["articleId": article])
    guard self.owner == owner else { throw ReaderError.login }
    let copies = library.held(article, for: owner)
    return DeletionCheck(
      preview: found.value,
      unsent: copies.reduce(0) { $0 + $1.unsentChanges },
      words: copies.reduce(0) { $0 + ($1.dictionaryLookups ?? []).count { $0.localOnly == true } },
      history: history)
  }

  private func sendChanges(in article: String, for owner: String) async throws -> Bool {
    guard let library else { throw ReaderError.login }
    var failed = false
    for id in library.stories.filter({ $0.copies(article, for: owner) }).map(\.id) {
      while inFlight.contains(id) { try await Task.sleep(for: .milliseconds(100)) }
      guard let story = library.stories.first(where: { $0.id == id }),
        story.sync?.pending(story) == true
      else { continue }
      do { try await reconcile(id, refresh: false) } catch {
        failed = failed || library.stories.contains { $0.id == id && holdsHistory($0) }
      }
    }
    return failed
      || library.twins.contains { $0.copies(article, for: owner) && holdsHistory($0) }
  }

  private func holdsHistory(_ story: Story) -> Bool {
    story.dictionaryLookups?.contains { $0.localOnly != true } == true
      || measuring(story.accountID) && story.readingTimes?.isEmpty == false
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
      guard await isGone(article, for: owner) else { throw error }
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

  private func isGone(_ article: String, for owner: String) async -> Bool {
    guard self.owner == owner else { return false }
    do {
      try await stillHeld(["articleId": article])
      return false
    } catch { return self.owner == owner && error as? ReaderError == .gone }
  }
}

struct ArticleDeletion: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  let story: Story
  let deleted: () -> Void
  @State private var check: DeletionCheck?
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
          if let check {
            Text(check.facts(kind)).fixedSize(horizontal: false, vertical: true)
          } else if let loadProblem {
            RetryRow(message: loadProblem) {
              account.reconnect()
              Task { await load() }
            }
          } else {
            ProgressView("Checking what you saved in it…")
          }
        }
        if check != nil {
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

  private func load() async {
    guard !deleting, check == nil else { return }
    loadProblem = nil
    guard let owner = account.owner, owner == story.accountID else {
      loadProblem = account.signedOut ? "Sign in to delete this \(kind)." : reconnect
      return
    }
    do { check = try await account.checkDeletion(of: article) } catch {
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
        let latest = try await account.checkDeletion(of: article)
        guard latest == check else {
          check = latest
          problem = "What you saved in it has changed. Read the new list before you delete it."
          return
        }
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
