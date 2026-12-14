import SwiftUI

struct SavedPassage: Decodable, Identifiable, Equatable {
  struct Origin: Decodable, Equatable {
    let sourceArticleId: String?
    let sourceReference: String
    let reason: String
  }

  let _id: String
  let reference: String
  let estimatedReadMinutes: Double
  let origins: [Origin]
  var id: String { _id }
}

@MainActor @Observable final class SavedPassages {
  private(set) var items: [SavedPassage] = []
  private(set) var cursor: String?
  private(set) var loading = false
  private(set) var failure: String?
  private(set) var loaded = false
  private(set) var busy: String?
  private(set) var actionError: String?
  private(set) var failedAction: (SavedPassage, Bool)?
  private(set) var retryMore = false
  @ObservationIgnored private var generation = 0

  func load(_ owner: String, from account: AccountReader, more: Bool = false) async {
    guard account.owner == owner, !more || (cursor != nil && !loading) else { return }
    generation += 1
    let current = generation
    loading = true
    failure = nil
    retryMore = more
    defer { if current == generation { loading = false } }
    do {
      let result: PagedEntries<SavedPassage> = try await account.query(
        "scriptureKeeps:page", AccountShelf.options(12, after: more ? cursor : nil))
      guard current == generation, !Task.isCancelled, account.owner == owner else { return }
      var ids = Set<String>()
      items = ((more ? items : []) + result.page).filter { ids.insert($0.id).inserted }
      cursor = result.isDone ? nil : result.continueCursor
      loaded = true
    } catch {
      if current == generation && !Task.isCancelled {
        failure = error.blocking("Couldn’t load your saved Bible passages.")
      }
    }
  }

  func act(
    _ passage: SavedPassage, removing: Bool, owner: String, using account: AccountReader,
    visit: (URL) -> Void
  ) async {
    guard account.owner == owner, busy == nil, items.contains(passage) else { return }
    busy = passage.id
    actionError = nil
    failedAction = nil
    defer { busy = nil }
    do {
      if removing {
        try await account.send("scriptureKeeps:remove", ["keepId": passage.id])
        guard account.owner == owner else { return }
        generation += 1
        loading = false
        items.removeAll { $0.id == passage.id }
        if items.isEmpty && cursor != nil { await load(owner, from: account) }
      } else {
        let id: String = try await account.invoke(
          "action", "actions/bible:openReading", ["reference": passage.reference])
        guard account.owner == owner, !Task.isCancelled else { return }
        visit(AccountCopy.address(id))
      }
    } catch {
      guard account.owner == owner, !Task.isCancelled else { return }
      failedAction = (passage, removing)
      actionError =
        removing
        ? "Couldn’t remove \(passage.reference)."
        : "Couldn’t open \(passage.reference) in your chosen edition."
    }
  }
}

struct PassageShelf: View {
  @Environment(AccountReader.self) private var account
  let owner: String
  let passages: SavedPassages
  let cursor: String?
  let visit: (URL) -> Void
  @State private var removing: SavedPassage?

  var body: some View {
    Section("Kept Bible passages") {
      ForEach(passages.items) { item in
        VStack(alignment: .leading, spacing: 8) {
          HStack {
            Button(item.reference) { perform(item, removing: false) }
              .font(.system(.title3, design: .serif)).buttonStyle(RoomyButton())
              .listCursor(cursor == item.id)
            Spacer()
            if item.id == passages.busy { ProgressView() }
            Button("Remove", systemImage: "bookmark.slash") { removing = item }
              .buttonStyle(RoomyIcon())
              .accessibilityLabel("Remove \(item.reference) from saved passages")
              .question(
                "Remove \(item.reference) from saved passages?",
                isPresented: Binding(
                  get: { removing?.id == item.id }, set: { if !$0 { removing = nil } }
                )
              ) {
                Button("Remove", role: .destructive) { perform(item, removing: true) }
                Button("Cancel", role: .cancel) {}
              }
          }
          Text("About \(Int(item.estimatedReadMinutes.rounded(.up))) min in your chosen edition")
            .font(.footnote).foregroundStyle(DeskColor.muted)
          ForEach(item.origins.indices, id: \.self) { index in
            let origin = item.origins[index]
            if let id = origin.sourceArticleId {
              Button("Kept while reading \(origin.sourceReference)") {
                visit(AccountCopy.address(id))
              }
              .underline()
            } else {
              Text("Kept while reading \(origin.sourceReference)")
            }
            Text(origin.reason).foregroundStyle(DeskColor.muted)
          }.font(.subheadline)
          if let error = passages.actionError, let action = passages.failedAction,
            action.0.id == item.id
          {
            RetryRow(message: error) { perform(item, removing: action.1) }
          }
        }.buttonStyle(.borderless).disabled(passages.busy != nil)
      }
      if passages.loading {
        ProgressView("Loading passages")
      } else if let failure = passages.failure {
        RetryRow(message: failure) {
          Task { await passages.load(owner, from: account, more: passages.retryMore) }
        }
      } else if passages.cursor != nil {
        Button("More passages") { Task { await passages.load(owner, from: account, more: true) } }
      }
    }
  }

  private func perform(_ item: SavedPassage, removing: Bool) {
    Task {
      await passages.act(item, removing: removing, owner: owner, using: account, visit: visit)
    }
  }
}
