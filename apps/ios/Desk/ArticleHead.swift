import SwiftUI

struct ArticleHead: View {
  let story: Story
  let panels: ReaderPanels
  let alongside: Alongside
  let visit: (URL) -> Void
  let rate: () -> Void
  @Environment(AccountReader.self) private var account

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let feed = story.feed { source(feed) }
      if let topics = story.topics, !topics.isEmpty { labels(topics) }
      if let impression = story.impressionLine {
        Button(impression, action: rate).buttonStyle(DeskLink())
          .accessibilityHint("Goes to your impression")
      }
      if let note = story.reflection?.trimmed, !note.isEmpty {
        Button(action: rate) {
          Text("“\(note)”").font(.system(.callout, design: .serif)).italic()
            .foregroundStyle(DeskColor.soft).multilineTextAlignment(.leading)
            .frame(minHeight: 44, alignment: .leading)
        }.buttonStyle(.plain).accessibilityHint("Goes to your impression")
      }
      margin
    }
  }

  @ViewBuilder private func source(_ feed: StoryFeed) -> some View {
    if account.owner != nil {
      HStack(spacing: 6) {
        Text("From \(feed.title)" + (feed.isActive ? "" : " (paused)"))
          .foregroundStyle(DeskColor.muted)
        Button("Unsubscribe") { panels.show(.unsubscribe) }.buttonStyle(RoomyButton())
          .accessibilityLabel("Unsubscribe from \(feed.title)")
      }.font(.footnote)
    }
  }

  private func labels(_ topics: [String]) -> some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(topics, id: \.self) { topic in
          Button {
            var parts = URLComponents(
              url: AccountReader.root.appending(path: "library"), resolvingAgainstBaseURL: false)
            parts?.queryItems = [URLQueryItem(name: "q", value: topic)]
            if let url = parts?.url { visit(url) }
          } label: {
            Text(topic).font(.caption).foregroundStyle(DeskColor.soft)
              .padding(.horizontal, 10).frame(minHeight: 30)
              .background(DeskColor.chip, in: .rect(cornerRadius: 6))
              .frame(minHeight: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityHint("Shows other articles on this topic")
        }
      }
    }.scrollIndicators(.hidden)
  }

  @ViewBuilder private var margin: some View {
    if alongside.writing || story.margin?.waiting == true && account.owner != nil {
      HStack(spacing: 8) {
        ProgressView()
        Text("Reading alongside you").foregroundStyle(DeskColor.muted)
      }.font(.footnote).accessibilityElement(children: .combine)
    }
    if let notice = alongside.notice {
      Text(notice).font(.footnote).foregroundStyle(DeskColor.muted)
    }
    if let problem = alongside.problem { Problem(problem) }
  }
}

extension Story {
  var impressionLine: String? {
    let words =
      [
        rating.flatMap {
          Reflection.ratings.indices.contains($0 - 1) ? Reflection.ratings[$0 - 1] : nil
        }
      ].compactMap { $0 } + (impressions ?? [])
    return words.isEmpty ? nil : words.joined(separator: " · ")
  }
}

struct PagesToday: View {
  let revision: Int
  @Environment(AccountReader.self) private var account
  @State private var pages: RoomPages?

  var body: some View {
    ZStack(alignment: .leading) {
      if let pages, pages.visible {
        let day = pages.current
        let reached = day.goalWords.map { day.creditedWords >= $0 } ?? false
        Text(
          RoomPages.today(day.creditedWords, of: day.goalWords)
            + (reached ? " · Goal reached" : "")
        )
        .font(.footnote.monospacedDigit()).foregroundStyle(DeskColor.muted)
      }
    }
    .task(id: "\(account.owner ?? "")\(revision)") { await load() }
  }

  private func load() async {
    guard account.owner != nil else {
      pages = nil
      return
    }
    let date = RoomDate()
    let found: RoomPages? = try? await account.query(
      "readingPages:overview", ["today": date.today, "timeZone": date.zone, "days": 1])
    if let found { pages = found }
  }
}
