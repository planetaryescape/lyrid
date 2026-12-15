import SwiftUI

struct RoomPages: Decodable {
  struct Day: Decodable {
    let day: String
    let creditedWords: Int
    let goalWords: Int?

    var summary: String {
      let pages = RoomPages.format(creditedWords)
      guard let goalWords else { return pages }
      let reached = creditedWords >= goalWords ? " · Reached" : ""
      return "\(pages) of \(RoomPages.format(goalWords))\(reached)"
    }
  }
  let today, timeZone: String
  let trackedFrom, pendingGoalDay: String?
  let visible: Bool
  let goalWords, pendingGoalWords: Int?
  let history: [Day]

  static func format(_ words: Int) -> String {
    if words > 0 && words < 30 { return "<0.1" }
    return (Double(words) / 300).formatted(.number.precision(.fractionLength(0...1)))
  }

  static func today(_ words: Int, of goal: Int? = nil) -> String {
    let aim = goal.map { " of \(format($0))" } ?? ""
    return format(words) + aim + ((goal ?? words) == 300 ? " page today" : " pages today")
  }

  var current: Day {
    let scheduled = pendingGoalDay.map { $0 <= today } == true ? pendingGoalWords : goalWords
    return history.first { $0.day == today }
      ?? Day(day: today, creditedWords: 0, goalWords: scheduled)
  }

  static func parse(_ text: String) -> Int? {
    guard let pages = Int(text.trimmingCharacters(in: .whitespacesAndNewlines)),
      (1...1000).contains(pages)
    else { return nil }
    return pages
  }

  func days(_ period: RoomPeriod) -> [String] {
    let formatter = RoomDate.dayFormatter(.gmt)
    guard let date = formatter.date(from: today) else { return [] }
    let count = period == .month ? Int(today.suffix(2)) ?? 0 : period.days
    return (0..<count).map { formatter.string(from: date.addingTimeInterval(-Double($0) * 86_400)) }
  }

  func summary(_ day: String) -> String {
    guard let trackedFrom, day >= trackedFrom else { return "Not tracked" }
    return history.first { $0.day == day }?.summary ?? "0"
  }
}

struct RoomGoal: View {
  @Environment(AccountReader.self) private var account
  let pages: RoomPages
  let period: RoomPeriod
  let refresh: () -> Void
  @State private var editing = false
  @State private var draft = ""
  @State private var saving = false
  @State private var failure: String?

  var body: some View {
    RoomSection(title: "Estimated pages") {
      let day = pages.current
      if pages.visible, let goal = day.goalWords, goal > 0 {
        ProgressView(value: Double(min(day.creditedWords, goal)), total: Double(goal)) {
          Text(RoomPages.today(day.creditedWords, of: goal))
        }
        if day.creditedWords >= goal { Label("Goal reached", systemImage: "checkmark.circle") }
      } else {
        Text(RoomPages.today(day.creditedWords))
      }
      if let start = pages.pendingGoalDay, start > pages.today,
        pages.pendingGoalWords != day.goalWords
      {
        if let next = pages.pendingGoalWords {
          Text(
            "\(RoomPages.format(next)) pages a day from \(DisplayBoard.text(start, .dateTime.day().month(.wide)))"
          ).foregroundStyle(
            DeskColor.muted)
        } else {
          Text("Daily goal off from \(DisplayBoard.text(start, .dateTime.day().month(.wide)))")
            .foregroundStyle(DeskColor.muted)
        }
      }
      Button(pages.visible ? "Edit daily goal" : "Set a daily goal") {
        draft = String((pages.pendingGoalWords ?? day.goalWords ?? 3000) / 300)
        failure = nil
        editing = true
      }.buttonStyle(RoomyButton())
      Text(
        "One page is 300 words. Downloads count when their paragraphs match the web article. Visible article text counts once, even if you stop partway through. Rereading, listening alone and books don’t add pages."
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
      Text(
        pages.trackedFrom.map {
          "Tracking began \(DisplayBoard.text($0, .dateTime.day().month(.wide).year())) in \(pages.timeZone)."
        }
          ?? "Page tracking hasn’t started yet."
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
      DisclosureGroup("Daily history") {
        ForEach(pages.days(period), id: \.self) { day in
          LabeledContent(
            DisplayBoard.text(day, .dateTime.day().month(.wide).year()), value: pages.summary(day)
          ).padding(.vertical, 4)
        }
      }
    }
    .sheet(isPresented: $editing) {
      NavigationStack {
        PaperForm {
          Section {
            LabeledContent("Pages a day") {
              TextField("Pages a day", text: $draft, prompt: .quiet("1")).keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
            }
          } footer: {
            Text(
              RoomPages.parse(draft) == nil && !draft.isEmpty
                ? "Enter a whole number from 1 to 1,000."
                : "Your first goal starts today. Changes start tomorrow. Turning off your goal hides it now and keeps your history."
            ).foregroundStyle(DeskColor.muted)
          }
          if let failure { Problem(failure) }
          if saving { ProgressView("Saving goal") }
          if pages.visible {
            Button("Turn off goal", role: .destructive) { save(nil) }
              .foregroundStyle(DeskColor.loud)
          }
        }
        .disabled(saving)
        .navigationTitle("Daily goal")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { editing = false }.disabled(saving)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") { if let pages = RoomPages.parse(draft) { save(pages) } }
              .disabled(saving || RoomPages.parse(draft) == nil)
          }
        }
      }
      .escape { if !saving { editing = false } }
      .interactiveDismissDisabled(saving)
    }
  }

  private func save(_ amount: Int?) {
    guard !saving, let owner = account.owner else { return }
    Feedback.shared.tap()
    saving = true
    failure = nil
    Task {
      defer { saving = false }
      guard account.owner == owner else { return }
      do {
        try await account.send(
          "readingPages:setGoal",
          ["timeZone": pages.timeZone, "pages": (amount as Any?) ?? NSNull()])
        guard account.owner == owner else { return }
        editing = false
        refresh()
      } catch {
        failure = "Couldn’t save your goal. \(error.plain)"
      }
    }
  }
}

struct RoomMerge: Decodable {
  let suggestionId, into, from: String
  let strong, merging: Bool
}

struct RoomMergeChoice: View {
  @Environment(AccountReader.self) private var account
  let suggestion: RoomMerge
  let refresh: () -> Void
  @State private var confirming = false
  @State private var saving = false
  @State private var failure: String?

  var body: some View {
    RoomSection(title: "Related topics") {
      if suggestion.merging {
        Text("Merging “\(suggestion.from)” into “\(suggestion.into)”.")
        Button("Refresh", action: refresh).buttonStyle(RoomyButton())
      } else {
        Text("Do “\(suggestion.from)” and “\(suggestion.into)” mean the same thing?")
        Button("Review suggestion") { confirming = true }.buttonStyle(RoomyButton()).disabled(
          saving
        )
        .question(
          "Merge “\(suggestion.from)” into “\(suggestion.into)”?", isPresented: $confirming
        ) {
          Button("Merge topics", role: .destructive) { decide(merge: true) }
          Button("Keep both") { decide(merge: false) }
          Button("Decide later", role: .cancel) {}
        } message: {
          Text(
            "Merging moves article links to “\(suggestion.into)” and can’t be undone. Keeping both dismisses this suggestion for good."
          )
        }
        if saving { ProgressView("Saving your choice") }
        if let failure { Text(failure) }
      }
    }
  }

  private func decide(merge: Bool) {
    guard !saving, let owner = account.owner else { return }
    saving = true
    failure = nil
    Task {
      defer { saving = false }
      guard account.owner == owner else { return }
      do {
        try await account.send(
          merge ? "tagMerge:accept" : "tagMerge:keepBoth", ["suggestionId": suggestion.suggestionId]
        )
        if account.owner == owner { refresh() }
      } catch {
        failure = "Couldn’t save your choice. \(error.plain)"
      }
    }
  }
}
