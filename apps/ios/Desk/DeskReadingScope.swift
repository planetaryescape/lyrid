import SwiftUI

struct ReadingPreferences: Decodable {
  let enabled: Bool
  let scope: String
}

struct BibleChoice: View {
  struct Suggestions: Decodable {
    struct Item: Decodable {
      let reference: String
      let title: String
      let minutes: Double
      let reason: String
    }
    let passages: [Item]
  }

  @Environment(AccountReader.self) private var account
  let time: DeskTime?
  let visit: (URL) -> Void
  @State private var results: Suggestions?
  @State private var index = 0
  @State private var attempt = 0
  @State private var errorText: String?
  @State private var openProblem: String?
  @State private var opening = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if time == nil {
        Text("Choose a time for a Bible passage.")
      } else if let errorText {
        RetryRow(message: errorText) { attempt += 1 }
      } else if let results {
        if results.passages.indices.contains(index) {
          let passage = results.passages[index]
          Text(passage.title).font(.system(.title2, design: .serif))
          Text("\(passage.reference) · \(Int(passage.minutes.rounded(.up))) min").font(.footnote)
          Text(passage.reason).font(.subheadline)
          if let openProblem {
            RetryRow(message: openProblem) { openPassage(passage) }
          }
          HStack {
            Button(opening ? "Opening…" : "Read now") {
              openPassage(passage)
            }.buttonStyle(DeskButton(primary: true))
            if index > 0 {
              Button("Previous") {
                openProblem = nil
                index -= 1
              }
            }
            if index + 1 < results.passages.count {
              Button("Another") {
                openProblem = nil
                index += 1
              }
            }
          }.disabled(opening)
        } else {
          Text("No passage fits. Try a different time, or search for a topic.")
        }
      } else {
        ProgressView("Finding a passage…")
      }
    }
    .onDisappear { opening = false }
    .task(id: attempt) {
      guard let time else { return }
      errorText = nil
      openProblem = nil
      do {
        results = try await account.invoke(
          "action", "actions/bible:suggest", ["question": "", "minutes": time.rawValue])
      } catch {
        if !Task.isCancelled {
          errorText = error.blocking("Couldn’t find a passage.")
        }
      }
    }
  }

  private func openPassage(_ passage: Suggestions.Item) {
    opening = true
    openProblem = nil
    Task {
      defer { opening = false }
      do {
        let id: String = try await account.invoke(
          "action", "actions/bible:openReading", ["reference": passage.reference])
        guard opening else { return }
        visit(AccountCopy.address(id))
      } catch { openProblem = error.blocking("Couldn’t open this passage.") }
    }
  }
}

struct Revisit: Decodable, Equatable {
  struct Article: Decodable, Equatable { let title: String }
  let articleId: String
  let article: Article
  let daysSinceLastRead: Int

  var loved: String {
    func ago(_ number: Int, _ word: String) -> String {
      "\(number) \(word)\(number == 1 ? "" : "s") ago"
    }
    switch daysSinceLastRead {
    case ..<1: return "today"
    case ..<30: return ago(daysSinceLastRead, "day")
    case ..<365: return ago(Int((Double(daysSinceLastRead) / 30).rounded()), "month")
    default: return ago(Int((Double(daysSinceLastRead) / 365).rounded()), "year")
    }
  }
}

struct RevisitChoice: View {
  @Environment(AccountReader.self) private var account
  let item: Revisit
  let open: (Story) -> Void
  let next: () -> Void
  @State private var busy = false
  @State private var problem: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Worth revisiting · loved \(item.loved)").font(.subheadline)
      Text(item.article.title).font(.system(.title2, design: .serif))
      HStack {
        Button("Read again") { choose(true) }.buttonStyle(DeskButton(primary: true))
        Button("Not now") { choose(false) }.buttonStyle(DeskButton())
      }.disabled(busy)
      if let problem { Text(problem).font(.footnote) }
    }
    .onDisappear { busy = false }
  }

  private func choose(_ reading: Bool) {
    busy = true
    Task {
      defer { busy = false }
      do {
        let story = reading ? try await account.readArticle(item.articleId) : nil
        guard busy else { return }
        try await account.send(
          reading ? "lovedArticles:advanceReview" : "lovedArticles:snooze",
          ["articleId": item.articleId])
        guard busy else { return }
        next()
        if let story { open(story) }
      } catch { problem = error.plain }
    }
  }
}
