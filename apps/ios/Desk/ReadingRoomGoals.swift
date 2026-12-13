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
          Text("\(RoomPages.format(day.creditedWords)) of \(RoomPages.format(goal)) pages today")
        }
        if day.creditedWords >= goal { Label("Goal reached", systemImage: "checkmark.circle") }
      } else {
        Text("\(RoomPages.format(day.creditedWords)) pages today")
      }
      if let start = pages.pendingGoalDay, start > pages.today,
        pages.pendingGoalWords != day.goalWords
      {
        if let next = pages.pendingGoalWords {
          Text("\(RoomPages.format(next)) pages a day from \(start)").foregroundStyle(DeskColor.muted)
        } else {
          Text("Daily goal off from \(start)").foregroundStyle(DeskColor.muted)
        }
      }
      Button(pages.visible ? "Edit daily goal" : "Set a daily goal") {
        draft = String((pages.pendingGoalWords ?? day.goalWords ?? 3000) / 300)
        failure = nil
        editing = true
      }.frame(minHeight: 44)
      Text(
        "One page is 300 words. Downloads count when their paragraphs match the web article. Visible article text counts once, even if you stop partway through. Rereading, listening alone and books don’t add pages."
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
      Text(
        pages.trackedFrom.map { "Tracking began \($0) in \(pages.timeZone)." }
          ?? "Page tracking hasn’t started yet."
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
      DisclosureGroup("Daily history") {
        ForEach(pages.days(period), id: \.self) { day in
          LabeledContent(day, value: pages.summary(day)).padding(.vertical, 4)
        }
      }
    }
    .sheet(isPresented: $editing) {
      NavigationStack {
        PaperForm {
          Section {
            TextField("Pages a day", text: $draft).keyboardType(.numberPad)
            if RoomPages.parse(draft) == nil { Text("Enter a whole number from 1 to 1,000.") }
          } footer: {
            Text(
              "Your first goal starts today. Changes start tomorrow. Turning off your goal hides it now and keeps your history."
            )
          }
          if let failure { Text(failure) }
          if saving { ProgressView("Saving goal") }
          if pages.visible { Button("Turn off goal", role: .destructive) { save(nil) } }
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
      }.interactiveDismissDisabled(saving)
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
        failure = "Couldn’t save your goal. \(error.localizedDescription)"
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
        Button("Refresh", action: refresh).frame(minHeight: 44)
      } else {
        Text("Do “\(suggestion.from)” and “\(suggestion.into)” mean the same thing?")
        Button("Review suggestion") { confirming = true }.frame(minHeight: 44).disabled(saving)
          .confirmationDialog(
            "Merge “\(suggestion.from)” into “\(suggestion.into)”?", isPresented: $confirming,
            titleVisibility: .visible
          ) {
            Button("Merge topics", role: .destructive) { decide(merge: true) }
            Button("Keep both") { decide(merge: false) }
            Button("Cancel", role: .cancel) {}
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
        failure = "Couldn’t save your choice. \(error.localizedDescription)"
      }
    }
  }
}
