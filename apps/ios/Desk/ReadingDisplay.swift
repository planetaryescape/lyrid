import SwiftUI

@MainActor @Observable final class DisplayBoard {
  struct Bar: Equatable, Identifiable {
    let day: String
    let words: Int
    let tracked: Bool

    var id: String { day }
    var value: String { tracked ? RoomPages.format(words) : "—" }
    var name: String { DisplayBoard.text(day, .dateTime.weekday(.abbreviated)) }
    var spoken: String {
      let day = DisplayBoard.text(day, .dateTime.weekday(.wide))
      return tracked ? "\(day), \(value) estimated pages" : "\(day), not tracked"
    }
  }

  private(set) var pages: RoomPages?
  private(set) var time: RoomTime?
  private(set) var failed = false
  @ObservationIgnored private var owner: String?

  var words: Int { row?.creditedWords ?? 0 }
  var goal: Int? { pages?.visible == true ? row?.goalWords : nil }
  var today: String {
    pages.map { Self.text($0.today, .dateTime.weekday(.wide).day().month(.wide)) } ?? ""
  }

  var goalLine: String {
    guard let pages else { return "Loading your progress…" }
    if let goal {
      return words >= goal
        ? "Daily goal reached" : "\(RoomPages.format(goal - words)) pages to your goal"
    }
    return pages.visible && row == nil ? "Preparing today’s goal…" : "No daily goal set"
  }

  var pending: String? {
    guard let pages, let start = pages.pendingGoalDay, start > pages.today else { return nil }
    let change =
      pages.pendingGoalWords.map { "\(RoomPages.format($0)) pages a day" } ?? "goal off"
    return "From \(Self.text(start, .dateTime.day().month(.wide))): \(change)"
  }

  var week: [Bar] {
    guard let pages else { return [] }
    return pages.days(.thirty).prefix(7).reversed().map { day in
      Bar(
        day: day, words: pages.history.first { $0.day == day }?.creditedWords ?? 0,
        tracked: pages.trackedFrom.map { day >= $0 } ?? false)
    }
  }

  var peak: Int { max(300, week.map(\.words).max() ?? 0) }

  private var row: RoomPages.Day? { pages?.history.first { $0.day == pages?.today } }

  func load(_ account: AccountReader) async {
    if owner != account.owner {
      owner = account.owner
      (pages, time, failed) = (nil, nil, false)
    }
    guard let owner else { return }
    let date = RoomDate()
    do {
      let pages: RoomPages = try await account.query(
        "readingPages:overview", ["timeZone": date.zone, "today": date.today, "days": 30])
      let time: RoomTime = try await account.query(
        "stats:readingRoom",
        [
          "timeZone": pages.timeZone, "today": pages.today,
          "period": RoomPeriod.thirty.rawValue,
        ])
      guard account.owner == owner, !Task.isCancelled else { return }
      (self.pages, self.time, failed) = (pages, time, false)
    } catch { if account.owner == owner, !Task.isCancelled { failed = true } }
  }

  nonisolated static func text(_ day: String, _ style: Date.FormatStyle) -> String {
    var style = style
    style.timeZone = .gmt
    return RoomDate.dayFormatter(.gmt).date(from: day)?.formatted(style) ?? day
  }
}

struct ReadingDisplay: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.scenePhase) private var phase
  @ScaledMetric(relativeTo: .largeTitle) private var numeral = 112.0
  @State private var board = DisplayBoard()
  @State private var awake = false
  let visit: (URL) -> Void

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 32) {
        today
        week
        month
        footer
      }
      .frame(maxWidth: 660, alignment: .leading).padding(24).frame(maxWidth: .infinity)
    }
    .onPaper().foregroundStyle(DeskColor.ink)
    .navigationTitle("Today’s reading").navigationBarTitleDisplayMode(.inline)
    .toolbarVisibility(.hidden, for: .tabBar)
    .task(id: "\(account.owner ?? "")-\(phase == .active)") {
      while phase == .active, !Task.isCancelled {
        await board.load(account)
        try? await Task.sleep(for: .seconds(20))
      }
    }
    .onChange(of: awake) { UIApplication.shared.isIdleTimerDisabled = awake }
    .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
    .onAppear { UIApplication.shared.isIdleTimerDisabled = awake }
  }

  private var today: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(board.today)
        Spacer()
        if account.owner == nil {
          SignInButton().buttonStyle(DeskLink())
        } else if board.failed {
          Text(board.pages == nil ? "Reconnecting…" : "Reconnecting · saved totals")
        }
      }
      .font(.subheadline).foregroundStyle(DeskColor.muted)
      HStack(alignment: .lastTextBaseline, spacing: 12) {
        Text(board.pages == nil ? "—" : RoomPages.format(board.words))
          .font(.system(size: numeral, weight: .light, design: .serif)).monospacedDigit()
          .lineLimit(1).minimumScaleFactor(0.4)
        Text("estimated pages").font(.subheadline).foregroundStyle(DeskColor.muted)
      }
      .accessibilityElement(children: .combine)
      HStack(alignment: .firstTextBaseline) {
        Text(board.goalLine)
        Spacer()
        if let goal = board.goal {
          Text("\(RoomPages.format(board.words)) / \(RoomPages.format(goal))").monospacedDigit()
            .foregroundStyle(DeskColor.muted).accessibilityHidden(true)
        }
      }
      .font(.system(.title3, design: .serif))
      if let goal = board.goal, goal > 0 {
        ProgressView(value: Double(min(board.words, goal)), total: Double(goal))
          .tint(DeskColor.ink).accessibilityLabel("Today’s page goal")
      }
      if let pending = board.pending {
        Text(pending).font(.footnote).foregroundStyle(DeskColor.muted)
      }
    }
  }

  private var week: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .firstTextBaseline) {
        heading("The last seven days")
        Spacer()
        if board.pages != nil {
          Text("\(RoomPages.format(board.week.reduce(0) { $0 + $1.words })) pages")
            .font(.subheadline).foregroundStyle(DeskColor.muted)
        }
      }
      HStack(alignment: .bottom, spacing: 8) {
        ForEach(board.week) { bar in
          VStack(spacing: 6) {
            Text(bar.value).font(.caption).foregroundStyle(DeskColor.muted)
            ZStack(alignment: .bottom) {
              RoundedRectangle(cornerRadius: 4).fill(DeskColor.chip)
              RoundedRectangle(cornerRadius: 4)
                .fill(bar.day == board.pages?.today ? DeskColor.ink : DeskColor.pencil)
                .frame(
                  height: bar.words > 0
                    ? max(5, 120 * Double(bar.words) / Double(board.peak)) : 0)
            }
            .frame(height: 120)
            Text(bar.name).font(.caption).foregroundStyle(DeskColor.muted)
          }
          .lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth: .infinity)
          .dynamicTypeSize(...DynamicTypeSize.xLarge)
          .accessibilityElement(children: .ignore).accessibilityLabel(bar.spoken)
        }
      }
    }
  }

  private var month: some View {
    VStack(alignment: .leading, spacing: 12) {
      heading("Last 30 days")
      LabeledContent(
        "Reading time", value: board.time.map { ReadingWords.duration($0.activeTimeMs) } ?? "—")
      LabeledContent(
        "Days with reading", value: board.time.map { "\($0.readingDays) / 30" } ?? "—")
      if board.time?.partial == true {
        Text("Time and days cover your most recent visits only.").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
    }
  }

  private var footer: some View {
    VStack(alignment: .leading, spacing: 12) {
      Rectangle().fill(DeskColor.rule).frame(height: 1)
      Toggle("Keep the screen on", isOn: $awake).frame(minHeight: 44)
      Button("Goals and stats") { visit(AccountReader.root.appending(path: "reading")) }
        .buttonStyle(DeskLink())
      Text(
        "300 words = 1 estimated page\(board.pages.map { " · \($0.timeZone)" } ?? ""). Only saved reading counts. "
          + (board.pages?.trackedFrom.map {
            "Page tracking from \(DisplayBoard.text($0, .dateTime.day().month(.wide).year()))."
          }
            ?? "Earlier pages weren’t tracked.")
      )
      .font(.footnote).foregroundStyle(DeskColor.muted)
    }
  }

  private func heading(_ text: String) -> some View {
    Text(text).font(.system(.title3, design: .serif)).accessibilityAddTraits(.isHeader)
  }
}
