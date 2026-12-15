import SwiftUI

struct RoomTime: Decodable {
  struct Split: Decodable {
    let short, middle, long: Int
  }
  struct Feed: Decodable {
    let feedId, title: String
    let offered, opened, finished: Int
    let skipsMost: Bool
  }
  let activeTimeMs: Double
  let readingDays: Int
  let heat, shortSlots, longSlots: [Double]
  let weekday, weekend: Split
  let partial, readsPartial: Bool
  let feeds: [Feed]
}

private struct PartialNotice: View {
  let partial: Bool
  var body: some View {
    if partial {
      Text("Only recent activity is included. Try a shorter period.").font(.footnote)
        .foregroundStyle(DeskColor.muted)
    }
  }
}

struct RoomRhythm: View {
  let report: RoomTime
  let period: RoomPeriod
  let visit: (URL) -> Void
  @State private var measure = 0
  private static let measures = ["Minutes", "Short reads", "Long reads"]
  @Environment(\.dynamicTypeSize) private var size

  private var slots: [Double] {
    switch measure {
    case 1: report.shortSlots
    case 2: report.longSlots
    default: report.heat
    }
  }

  var body: some View {
    Text(ReadingWords.sentence(report, period)).font(.system(.title, design: .serif))
      .lineSpacing(4)
    if report.partial || report.readsPartial {
      Text(
        report.partial
          ? "This period has more visits than the room reads, so it shows the most recent ones. Choose a shorter period for every visit."
          : "Short against long counts your most recent reads only."
      ).font(.footnote).foregroundStyle(DeskColor.muted)
    }
    if report.readingDays > 0 {
      RoomSection(title: "When you read") {
        PaperMenu(title: "Show", shown: Self.measures[measure], selection: $measure) {
          ForEach(Self.measures.indices, id: \.self) { Text(Self.measures[$0]).tag($0) }
        }
        heatMap
        Text("Stronger color means more activity. Each visit counts toward the hour it began.")
          .font(
            .footnote
          ).foregroundStyle(DeskColor.muted)
        ShortAndLong(weekday: report.weekday, weekend: report.weekend)
      }
    }
    if !report.feeds.isEmpty {
      RoomSection(title: "Your sources") {
        Text("All time").foregroundStyle(DeskColor.muted)
        DisclosureGroup("From your feeds") {
          ForEach(report.feeds, id: \.feedId) { feed in
            VStack(alignment: .leading) {
              Text(feed.title).font(.headline)
              Text("\(feed.offered) offered · \(feed.opened) opened · \(feed.finished) finished")
              if feed.skipsMost {
                Text("You rarely open this source.").foregroundStyle(DeskColor.muted)
              }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
          }
          Button("Manage feeds") { visit(AccountReader.root.appending(path: "feeds")) }.frame(
            minHeight: 44)
        }
      }
    }
  }

  @ViewBuilder private var heatMap: some View {
    let values = slots
    let peak = values.max() ?? 0
    if values.count == 168 && peak > 0 {
      let names = Calendar.current.shortWeekdaySymbols
      let full = Calendar.current.weekdaySymbols
      let width: CGFloat = size.isAccessibilitySize ? 0 : 42
      VStack(spacing: 3) {
        HStack(spacing: 0) {
          Color.clear.frame(width: width, height: 1)
          ForEach([0, 6, 12, 18], id: \.self) { hour in
            Text("\(hour)").font(.caption).frame(maxWidth: .infinity, alignment: .leading)
          }
        }.accessibilityHidden(true)
        ForEach(0..<7, id: \.self) { day in
          let index = (day + 1) % 7
          let row = Array(values[(day * 24)..<(day * 24 + 24)])
          let summary = row.indices.filter { row[$0] > 0 }.map {
            "\($0):00, \(row[$0].formatted()) \(measure == 0 ? "minutes" : "reads")"
          }.joined(separator: ". ")
          VStack(alignment: .leading) {
            if size.isAccessibilitySize { Text(full[index]).font(.caption) }
            HStack(spacing: 2) {
              if !size.isAccessibilitySize {
                Text(names[index]).font(.caption).frame(width: width, alignment: .leading)
              }
              ForEach(0..<24, id: \.self) { hour in
                RoundedRectangle(cornerRadius: 2).fill(
                  DeskColor.ink.opacity(row[hour] == 0 ? 0.07 : 0.22 + 0.78 * row[hour] / peak)
                )
                .frame(height: 21)
              }
            }
          }.accessibilityElement(children: .ignore).accessibilityLabel(full[index])
            .accessibilityValue(summary.isEmpty ? "No activity" : summary)
        }
      }
    } else {
      Text("No activity for this measure.").foregroundStyle(DeskColor.muted)
    }
  }
}

struct RoomHabits: Decodable {
  struct Choice: Decodable { let minutes, count: Int }
  let timesChosen: [Choice]
  let anotherPresses, finishes, leftUnfinished: Int
  let partial: Bool

  @MainActor var report: some View {
    RoomSection(title: "How you read") {
      ForEach(timesChosen, id: \.minutes) { choice in
        LabeledContent("\(choice.minutes) min", value: "Chosen \(choice.count)×")
      }
      LabeledContent("Asked for another", value: anotherPresses.formatted())
      LabeledContent("Finished", value: finishes.formatted())
      LabeledContent("Left unfinished", value: leftUnfinished.formatted())
      PartialNotice(partial: partial)
    }
  }
}

struct RoomTopic: Decodable {
  let name: String
  let minutes: Double
  let articles, finished, skipped: Int
  let outcomesPartial: Bool

  var url: URL {
    let page = AccountReader.root.appending(path: "library")
    var parts = URLComponents(url: page, resolvingAgainstBaseURL: false)
    parts?.queryItems = [URLQueryItem(name: "topic", value: name)]
    let query = parts?.percentEncodedQuery
    parts?.percentEncodedQuery = query?.replacingOccurrences(of: "+", with: "%2B")
    return parts?.url ?? page
  }
}

struct RoomTopics: View {
  let topics: [RoomTopic]
  let visit: (URL) -> Void

  var body: some View {
    RoomSection(title: "What held your attention") {
      if topics.isEmpty {
        Text("No reading time on tagged articles yet.").foregroundStyle(DeskColor.muted)
      }
      ForEach(topics, id: \.name) { topic in
        Button {
          visit(topic.url)
        } label: {
          VStack(alignment: .leading, spacing: 6) {
            Text(topic.name).font(.headline)
            ProgressView(value: topic.minutes, total: max(0.1, topics.first?.minutes ?? 0))
            Text(
              "\(topic.minutes.formatted()) min · \(topic.articles) read · \(topic.finished)\(topic.outcomesPartial ? "+" : "") finished · \(topic.skipped)\(topic.outcomesPartial ? "+" : "") skipped"
            )
            .font(.subheadline).foregroundStyle(DeskColor.muted)
          }.multilineTextAlignment(.leading)
        }
      }
      if topics.contains(where: \.outcomesPartial) {
        Text("Some finishes and skips are missing.").font(.footnote)
      }
    }
  }
}

struct RoomLinger: Decodable {
  struct Topic: Decodable {
    let name: String
    let secondsPerParagraph: Double
    let paragraphs, articles: Int
  }
  let topics: [Topic]
  let partial: Bool

  @MainActor var report: some View {
    RoomSection(title: "Where you linger") {
      Text(
        "Average time on paragraphs you paused over for at least a second. A topic needs eight such paragraphs."
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
      ForEach(topics, id: \.name) { topic in
        VStack(alignment: .leading) {
          Text(topic.name).font(.headline)
          Text("\(topic.secondsPerParagraph.formatted()) seconds per paragraph")
          Text("\(topic.paragraphs.of("paragraph")) · \(topic.articles.of("article"))").font(
            .footnote
          )
          .foregroundStyle(DeskColor.muted)
        }
      }
      if topics.isEmpty { Text("No topics have enough paragraphs yet.") }
      PartialNotice(partial: partial)
    }
  }
}

struct RoomActivity: Decodable {
  struct Article: Decodable {
    let articleId, title: String
    let personalHighlights, personalUnderlines, notes, aiMarginNotes, importedHighlights,
      importedUnderlines: Int
    let personalMarksPerThousandWords, lastImportedAt, lastPersonalAt: Double?
    let wordCount: Int?
  }
  let articles: [Article]
  let partial, articlesPartial: Bool

  @MainActor func report(open: @escaping (Story) -> Void, visit: @escaping (URL) -> Void)
    -> some View
  {
    RoomSection(title: "Marks and notes") {
      if articles.isEmpty && !partial && !articlesPartial {
        Text("No marks or notes in this period.").foregroundStyle(DeskColor.muted)
      }
      ForEach(articles, id: \.articleId) { article in
        VStack(alignment: .leading, spacing: 6) {
          RoomArticle(
            title: article.title, place: Notebook.Place(article: article.articleId), open: open,
            visit: visit
          )
          .font(.system(.headline, design: .serif))
          Text(
            "\(article.personalHighlights.of("highlight")) · \(article.personalUnderlines.of("underline")) · \(article.notes.of("note"))"
          )
          if let density = article.personalMarksPerThousandWords, let words = article.wordCount {
            Text("\(density.formatted()) marks per 1,000 words · \(words) words")
          }
          if let time = article.lastPersonalAt {
            Text(
              "Last marked \(Date(timeIntervalSince1970: time / 1000).formatted(date: .abbreviated, time: .omitted))"
            )
          }
          if article.aiMarginNotes > 0 {
            Text("Marginalia’s notes opened · \(article.aiMarginNotes)")
          }
          if let time = article.lastImportedAt {
            Text(
              "Readwise imported \(article.importedHighlights) highlights and \(article.importedUnderlines) underlines. Last import \(Date(timeIntervalSince1970: time / 1000).formatted(date: .abbreviated, time: .omitted))."
            )
          }
        }.font(.subheadline)
      }
      if articlesPartial { Text("Only some articles are shown.").font(.footnote) }
      PartialNotice(partial: partial)
    }
  }
}
