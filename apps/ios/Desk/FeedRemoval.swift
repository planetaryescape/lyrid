import SwiftUI

struct FeedPreview: Decodable {
  let total, unread, unreadInReader, all, allInReader: Int
  let partial: Bool
  var unreadShared: Int?
  var allShared: Int?

  enum Choice: String, CaseIterable {
    case keep, unread, all
    var title: String {
      switch self {
      case .keep: "Keep all articles"
      case .unread: "Remove unopened articles"
      case .all: "Remove all without highlights or notes"
      }
    }
  }

  func detail(_ choice: Choice) -> String {
    let count = choice == .keep ? total : (choice == .unread ? unread : all)
    let quantity = partial ? "At least \(count)" : String(count)
    let noun = count == 1 && !partial ? "article" : "articles"
    if choice == .keep { return "\(quantity) \(noun) will stay in your library." }
    let reader = choice == .unread ? unreadInReader : allInReader
    let overlap = reader > 0 ? " \(reader) also came from Readwise Reader." : ""
    let shared = (choice == .unread ? unreadShared : allShared) ?? 0
    let links =
      shared > 0
      ? " Share links to \(partial ? "at least \(shared)" : String(shared)) of them stop working."
      : partial ? " Any share links to them stop working." : ""
    let protected =
      choice == .unread
      ? "Anything you opened, saved, loved or marked stays."
      : "Articles with highlights or notes stay."
    return "\(quantity) \(noun) will leave your library.\(overlap)\(links) \(protected)"
  }
}

struct FeedRemoval: View {
  let feed: FeedSubscription
  let model: FeedSubscriptions
  var removed: () -> Void = {}
  @Environment(\.dismiss) private var dismiss
  @State private var choice = FeedPreview.Choice.keep
  @State private var preview: FeedPreview?
  @State private var loadProblem: String?
  @State private var removing = false
  @State private var removeProblem: String?

  var body: some View {
    NavigationStack {
      PaperForm {
        Section {
          Text(feed.title).font(.system(.title2, design: .serif))
          Text("New posts will stop arriving. What should happen to the articles you already have?")
          if let preview {
            Picker("Articles", selection: $choice) {
              ForEach(FeedPreview.Choice.allCases, id: \.self) { option in
                Text(option.title).foregroundStyle(DeskColor.ink).tag(option)
              }
            }.pickerStyle(.inline)
            Text(preview.detail(choice)).font(.callout)
            if preview.partial {
              Text(
                "These counts cover only part of this feed. Your choice applies to the whole feed."
              )
              .font(.footnote).foregroundStyle(DeskColor.muted)
            }
          } else if let loadProblem {
            RetryRow(message: loadProblem) { Task { await load() } }
          } else {
            ProgressView("Counting articles…")
          }
        }
        if preview != nil {
          Section {
            Button("Unsubscribe", role: .destructive) { Task { await remove() } }
              .foregroundStyle(DeskColor.loud)
            if let removeProblem {
              Problem(removeProblem)
            }
          }
        }
      }
      .disabled(removing)
      .navigationTitle("Unsubscribe")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", role: .cancel) { dismiss() }.disabled(removing)
        }
      }
      .escape { if !removing { dismiss() } }
      .task { await load() }
    }
    .interactiveDismissDisabled(removing)
  }

  private func load() async {
    guard model.account.owner == model.owner else { return }
    loadProblem = nil
    do {
      preview = try await model.account.query("feeds:removalPreview", ["feedId": feed.id])
      if preview == nil { loadProblem = "Couldn’t count articles. Try again." }
    } catch { loadProblem = error.blocking("Couldn’t count articles.") }
  }

  private func remove() async {
    guard !removing, model.account.owner == model.owner else { return }
    removing = true
    removeProblem = nil
    defer { removing = false }
    do {
      try await model.account.send(
        "feeds:remove", ["feedId": feed.id, "articles": choice.rawValue])
      model.message =
        choice == .keep
        ? "Unsubscribed from \(feed.title)." : "Unsubscribed from \(feed.title). Removing articles…"
      model.failure = nil
      removed()
      dismiss()
      await model.refresh()
    } catch {
      removeProblem = error.told("Couldn’t confirm removal. Check your sources before trying again.")
    }
  }
}
