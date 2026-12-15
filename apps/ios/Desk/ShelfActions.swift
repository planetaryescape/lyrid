import SwiftUI

struct ShelfMembership {
  var saved: Bool
  var loved: Bool
  var archived: Bool
  let book: Bool
  let finishedAt: Double?

  @MainActor static func read(_ id: String, owner: String, account: AccountReader, stories: [Story])
    async throws -> Self
  {
    guard account.owner == owner else { throw ReaderError.login }
    let args = ["articleId": id]
    async let saved: Bool = account.query("savedArticles:isSaved", args)
    async let loved: Bool = account.query("lovedArticles:isLoved", args)
    let current: AccountArticle? = try await account.query("readerBootstrap:get", args)
    guard let current, let article = current.article, article._id == id else {
      throw ReaderError.empty
    }
    var result = try await Self(
      saved: saved, loved: loved, archived: article.finishedAt != nil, book: current.isBook,
      finishedAt: article.finishedAt)
    guard account.owner == owner else { throw ReaderError.login }
    for story in stories where story.accountID == owner && story.sync?.article == id {
      guard let sync = story.sync else { continue }
      if sync.saved != (story.saved ?? false) { result.saved = story.saved == true }
      if sync.favorite != story.favorite { result.loved = story.favorite }
      if sync.unit == nil && sync.finished != story.finished { result.archived = story.finished }
    }
    return result
  }
}

enum ShelfAction: Equatable {
  case save(Bool)
  case love(Bool)
  case archive
  case restore(reset: Bool)

  var path: String {
    switch self {
    case .save(let value): value ? "savedArticles:save" : "savedArticles:unsave"
    case .love(let value): value ? "lovedArticles:love" : "lovedArticles:unlove"
    case .archive: "articles:archive"
    case .restore: "articles:restore"
    }
  }

  func update(_ item: inout Story, resetChapters: Bool = false) {
    switch self {
    case .save(let value):
      item.saved = value
      item.sync?.saved = value
    case .love(let value):
      item.favorite = value
      item.sync?.favorite = value
    case .archive:
      guard item.sync?.unit == nil else { return }
      item.finished = true
      item.sync?.finished = true
    case .restore(let reset):
      guard item.sync?.unit == nil || resetChapters else { return }
      item.finished = false
      item.sync?.finished = false
      if reset || resetChapters {
        item.position = 0
        item.audioPosition = 0
        item.sync?.position = 0
        item.sync?.ignoreOldPlace = !resetChapters
      }
    }
  }

  struct Busy: LocalizedError {
    var errorDescription: String? { "This article is syncing. Try again in a moment." }
  }

  private struct ArchiveResult: Decodable {
    let changed: Bool
    let finishedAt: Double
  }

  private struct RestoreResult: Decodable {
    let resetChapters: Bool
    let progress: AccountPlace?
  }

  @discardableResult @MainActor func apply(
    _ id: String, owner: String, account: AccountReader, library: Library,
    expectedFinishedAt: Double? = nil
  ) async throws -> Double? {
    guard account.owner == owner else { throw ReaderError.login }
    let copies = Set(
      library.stories.filter { $0.accountID == owner && $0.sync?.article == id }.map(\.id))
    guard account.inFlight.isDisjoint(with: copies) else { throw Busy() }
    account.inFlight.formUnion(copies)
    defer {
      account.inFlight.subtract(copies)
      if account.anotherPass { account.queueSync() }
    }
    var resetChapters = false
    var progress: AccountPlace?
    var archivedAt: Double?
    var args: [String: Any] = ["articleId": id]
    switch self {
    case .archive:
      let result: ArchiveResult = try await account.mutate(path, args)
      if result.changed { archivedAt = result.finishedAt }
    case .restore:
      if let expectedFinishedAt { args["expectedFinishedAt"] = expectedFinishedAt }
      let result: RestoreResult = try await account.mutate(path, args)
      resetChapters = result.resetChapters
      progress = result.progress
    case .love, .save:
      try await account.send(path, args)
    }
    guard account.owner == owner else { throw ReaderError.login }
    if resetChapters {
      for index in library.twins.indices
      where library.twins[index].accountID == owner && library.twins[index].sync?.article == id
        && library.twins[index].sync?.unit != nil
        && (expectedFinishedAt == nil
          || library.twins[index].sync?.resetFromFinishedAt != expectedFinishedAt)
      {
        update(&library.twins[index], resetChapters: true)
        library.twins[index].sync?.resetFromFinishedAt = expectedFinishedAt
      }
    }
    for index in library.stories.indices
    where library.stories[index].accountID == owner && library.stories[index].sync?.article == id {
      if resetChapters, let unit = library.stories[index].sync?.unit {
        if let expectedFinishedAt,
          library.stories[index].sync?.resetFromFinishedAt == expectedFinishedAt
        {
          continue
        }
        update(&library.stories[index], resetChapters: true)
        library.stories[index].sync?.resetFromFinishedAt = expectedFinishedAt
        if let progress {
          let place = progress.location(unit: unit, count: library.stories[index].paragraphs.count)
          library.stories[index].position = place
          library.stories[index].sync?.position = place
          let finished = unit <= (progress.finishedThrough ?? -1)
          library.stories[index].finished = finished
          library.stories[index].sync?.finished = finished
        }
      } else {
        update(&library.stories[index])
      }
    }
    if !copies.isEmpty {
      do {
        try library.persist()
        library.onSave?()
      } catch {
        library.message =
          "Your account changed, but this device couldn’t save the update. "
          + error.plain
      }
    }
    return archivedAt
  }
}

struct ShelfActions: View {
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  let owner: String
  let row: ShelfRow
  let changed: (ShelfAction, Double?) -> Void
  @State private var membership: ShelfMembership?
  @State private var busy = false
  @State private var failure: String?
  @State private var confirm: ShelfAction?
  @State private var attempt = 0

  var body: some View {
    NavigationStack {
      PaperList {
        Text(row.title).font(.system(.title3, design: .serif))
        if let membership {
          Button(
            membership.saved ? "Remove from Saved" : "Save for later",
            systemImage: membership.saved ? "bookmark.slash" : "bookmark"
          ) {
            if membership.saved { confirm = .save(false) } else { change(.save(true)) }
          }
          Button(
            membership.loved ? "Remove from Loved" : "Love",
            systemImage: membership.loved ? "heart.slash" : "heart"
          ) {
            change(.love(!membership.loved))
          }
          if membership.archived {
            Button("Mark unread", systemImage: "arrow.uturn.backward") {
              confirm = .restore(reset: true)
            }
          } else {
            Button("Archive", systemImage: "archivebox") {
              if membership.book { confirm = .archive } else { change(.archive) }
            }
          }
        }
        if busy { ProgressView("Updating library") }
        if let failure {
          if membership == nil {
            RetryRow(message: failure) { attempt += 1 }
          } else {
            Text(failure).font(.footnote)
          }
        } else if membership == nil {
          ProgressView("Checking your shelves")
        }
      }.disabled(busy)
        .navigationTitle("Library").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close") { dismiss() }.disabled(busy)
          }
        }
        .escape({ if !busy { dismiss() } }, when: confirm == nil)
        .question(
          question,
          isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
          presenting: confirm
        ) { action in
          Button(label(action), role: .destructive) { change(action) }
          Button("Cancel", role: .cancel) {}
        }
    }
    .presentationDetents([.medium, .large])
    .interactiveDismissDisabled(busy)
    .task(id: attempt) {
      failure = nil
      do {
        membership = try await ShelfMembership.read(
          row.id, owner: owner, account: account, stories: library.stories)
      } catch { if !Task.isCancelled { failure = error.plain } }
    }
  }

  private func label(_ action: ShelfAction) -> String {
    switch action {
    case .save: "Remove from Saved"
    case .archive: "Archive book"
    case .restore: "Mark unread"
    case .love: "Remove from Loved"
    }
  }

  private var question: String {
    switch confirm {
    case .archive: "Archive the whole book?"
    case .restore:
      membership?.book == true
        ? "Mark the whole book unread? This can reset your chapter progress."
        : "Start this article again? Your notes will stay."
    default: "Remove this article from Saved?"
    }
  }

  private func change(_ action: ShelfAction) {
    guard !busy else { return }
    busy = true
    failure = nil
    Task {
      defer { busy = false }
      do {
        let archivedAt = try await action.apply(
          row.id, owner: owner, account: account, library: library,
          expectedFinishedAt: membership?.finishedAt)
        changed(action, archivedAt)
        dismiss()
      } catch { failure = error.plain }
    }
  }
}
