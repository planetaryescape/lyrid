import SwiftUI

struct BookFoot: View {
  let story: Story
  let contents: () -> Void
  let open: (Story) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @State private var book: AccountBook?
  @State private var opening = StoryOpening()

  var body: some View {
    if let sync = story.sync, let unit = sync.unit {
      let copies = OfflineCopies(library.stories).chapters(of: sync.article)
      let chapters = Chapter.list(book, copies: copies)
      VStack(alignment: .leading, spacing: 14) {
        Divider()
        if let book {
          Text("Part \(unit + 1) of \(book.outline.count)").font(.caption)
            .foregroundStyle(DeskColor.muted)
        }
        if let next = chapters.first(where: { $0.id == unit + 1 }) {
          Button {
            read(next, of: sync.article)
          } label: {
            VStack(alignment: .leading, spacing: 4) {
              Text((["Next"] + next.details).joined(separator: " · ")).font(.footnote)
                .foregroundStyle(DeskColor.muted)
              Text(next.title).font(.system(.title2, design: .serif))
                .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(DeskColor.surface, in: .rect(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(DeskColor.rule) }
          }.buttonStyle(.plain)
        } else if book != nil {
          Text("That’s the end of the book.")
        }
        HStack(spacing: 24) {
          if let previous = chapters.first(where: { $0.id == unit - 1 }) {
            Button("Previous part") { read(previous, of: sync.article) }
          }
          Button("All parts", action: contents)
          if opening.active != nil { ProgressView().accessibilityLabel("Opening") }
        }.buttonStyle(DeskLink())
        if let failure = opening.failure { Problem(failure) }
      }
      .task(id: account.owner) {
        guard account.owner != nil else { return }
        let found: BookLookup? = try? await account.query(
          "books:get", ["articleId": sync.article])
        book = found?.book ?? book
      }
      .onDisappear { opening.cancel() }
    }
  }

  private func read(_ chapter: Chapter, of article: String) {
    opening.begin(String(chapter.id)) {
      try await AccountCopy.open(
        article, unit: chapter.id, signedIn: account.owner != nil, stories: library.stories,
        read: { try await account.readArticle($0, unit: $1) }, show: open)
    }
  }
}
