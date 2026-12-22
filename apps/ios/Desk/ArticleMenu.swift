import SwiftUI

struct ArticleChoices: Equatable {
  struct Landmark: Equatable, Identifiable {
    let id: Int
    let title: String
  }

  var sheet, finished, favorite, saved, chapters, following: Bool
  var rewriting: Bool?
  var adding: Bool?
  var article: String?
  var sharing: Bool
  var deletion: String?
  var url: URL?
  var paragraphs: [String]
  var away: String?
  var landmarks: [Landmark]
}

enum ArticleChoice {
  case finish, love, save, rate, rewrite, more, follow, listen, copy, back
  case show(ReaderPanel)
  case jump(Int)
}

struct ArticleMenu: View, Equatable {
  let choices: ArticleChoices
  let choose: (ArticleChoice) -> Void

  nonisolated static func == (one: ArticleMenu, other: ArticleMenu) -> Bool {
    one.choices == other.choices
  }

  var body: some View {
    if choices.sheet {
      Button("Article options", systemImage: "ellipsis") { choose(.show(.options)) }
    } else {
      Menu {
        ArticleItems(choices: choices, spread: false, choose: choose)
      } label: {
        Label("Article options", systemImage: "ellipsis")
      }
    }
  }
}

struct ArticleOptions: View {
  let choices: ArticleChoices
  let choose: (ArticleChoice) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      PaperList {
        Section { ArticleItems(choices: choices, spread: true, choose: choose) }
        Section("Go to") { ArticlePlaces(choices: choices, choose: choose) }
      }
      .navigationTitle("Article options").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Close") { dismiss() } }.escape { dismiss() }
    }.tint(DeskColor.ink).presentationBackground(DeskColor.page)
  }
}

private struct ArticleItems: View {
  let choices: ArticleChoices
  let spread: Bool
  let choose: (ArticleChoice) -> Void

  var body: some View {
    if spread { standing } else { ControlGroup { standing } }
    Button("Map and search", systemImage: "list.number") { choose(.show(.map)) }
    if !spread {
      Menu("Go to", systemImage: "arrow.up.and.down.text.horizontal") {
        ArticlePlaces(choices: choices, choose: choose)
      }
    }
    if choices.chapters {
      Button("Chapters", systemImage: "list.bullet") { choose(.show(.chapters)) }
    }
    Button("Ask the article", systemImage: "text.bubble") { choose(.show(.ask)) }
    Button("Notes", systemImage: "note.text") { choose(.show(.notes)) }
    Button("Rate this article", systemImage: "star") { choose(.rate) }
    if choices.rewriting == true || choices.adding == true {
      Button("Writing margin notes…", systemImage: "hourglass") {}.disabled(true)
    } else {
      if choices.adding != nil {
        Button("More margin notes", systemImage: "text.badge.plus") { choose(.more) }
      }
      if choices.rewriting != nil {
        Button("Replace margin notes…", systemImage: "arrow.counterclockwise") { choose(.rewrite) }
      }
    }
    if choices.following {
      Button("Follow along", systemImage: "headphones") { choose(.follow) }
    }
    Button("Listen from here", systemImage: "headphones") { choose(.listen) }
    if choices.sharing {
      Button("Share article…", systemImage: "link.badge.plus") {
        choose(.show(.share))
      }
    }
    if spread { sending } else { ControlGroup { sending } }
    if let deletion = choices.deletion {
      if !spread { Divider() }
      Button(deletion, systemImage: "trash", role: .destructive) { choose(.show(.delete)) }
        .foregroundStyle(DeskColor.loud)
    }
  }

  @ViewBuilder private var standing: some View {
    Button(
      choices.finished ? (spread ? "Mark unread" : "Unread") : "Done",
      systemImage: choices.finished ? "arrow.uturn.backward" : "checkmark"
    ) { choose(.finish) }.accessibilityLabel(choices.finished ? "Mark unread" : "Done")
    Button(
      choices.favorite ? (spread ? "Remove from Loved" : "Unlove") : "Love",
      systemImage: choices.favorite ? "heart.fill" : "heart"
    ) { choose(.love) }.accessibilityLabel(choices.favorite ? "Remove from Loved" : "Love")
    Button(
      choices.saved
        ? (spread ? "Remove from Saved" : "Unsave") : (spread ? "Save for later" : "Save"),
      systemImage: choices.saved ? "bookmark.fill" : "bookmark"
    ) { choose(.save) }.accessibilityLabel(choices.saved ? "Remove from Saved" : "Save for later")
  }

  @ViewBuilder private var sending: some View {
    if choices.article != nil {
      Button("Copy link", systemImage: "link") { choose(.copy) }
    }
    if let url = choices.url {
      ShareLink(item: url)
      Link(destination: url) { Label(spread ? "Open original" : "Original", systemImage: "safari") }
        .accessibilityLabel("Open original")
    } else {
      ShareLink(item: choices.paragraphs.joined(separator: "\n\n"))
    }
  }
}

private struct ArticlePlaces: View {
  let choices: ArticleChoices
  let choose: (ArticleChoice) -> Void

  var body: some View {
    if let away = choices.away {
      Button(away, systemImage: "arrow.uturn.backward") { choose(.back) }
    }
    Button("Beginning", systemImage: "arrow.up.to.line") { choose(.jump(-1)) }
    Button("Reflection", systemImage: "square.and.pencil") { choose(.rate) }
    ForEach(choices.landmarks) { landmark in
      Button(landmark.title) { choose(.jump(landmark.id)) }
    }
  }
}
