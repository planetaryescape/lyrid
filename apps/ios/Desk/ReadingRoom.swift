import SwiftUI

enum RoomPeriod: String, CaseIterable {
  case month
  case thirty = "30days"
  case ninety = "90days"

  var label: String {
    switch self {
    case .month: "This month"
    case .thirty: "Last 30 days"
    case .ninety: "Last 90 days"
    }
  }

  var days: Int {
    switch self {
    case .month: 31
    case .thirty: 30
    case .ninety: 90
    }
  }
}

struct RoomDate: Equatable {
  let today: String
  let zone: String
  let monthStart: Double
  let monthEnd: Double

  init(_ date: Date = .now, zone: TimeZone = .current) {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    self.zone = zone.identifier
    today = Self.dayFormatter(zone).string(from: date)
    let interval = calendar.dateInterval(of: .month, for: date)!
    monthStart = interval.start.timeIntervalSince1970 * 1000
    monthEnd = interval.end.timeIntervalSince1970 * 1000
  }

  static func dayFormatter(_ zone: TimeZone) -> DateFormatter {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = zone
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter
  }

  func arguments(_ period: RoomPeriod) -> [String: Any] {
    ["timeZone": zone, "today": today, "period": period.rawValue]
  }
}

struct ReadingRoom: View {
  @Environment(AccountReader.self) private var account
  @Environment(PageCelebration.self) private var celebration
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @State private var dictionary = false
  @State private var date = RoomDate()
  @State private var period = RoomPeriod.month
  @State private var revision = UUID()
  @State private var trouble = RoomTrouble()
  @Environment(\.scenePhase) private var phase

  var body: some View {
    Group {
      if let owner = account.owner {
        ScrollView {
          VStack(alignment: .leading, spacing: 24) {
            if dictionary {
              RoomDictionary(date: date, open: open, visit: visit)
            } else {
              Picker("Reading period", selection: $period) {
                ForEach(RoomPeriod.allCases, id: \.self) { period in
                  Text(period.label).tag(period)
                }
              }.pickerStyle(.menu).frame(minHeight: 44)
              if celebration.failed {
                VStack(alignment: .leading, spacing: 4) {
                  Problem("Daily page tracking could not start.")
                  Button("Try again") { Task { await celebration.check(account) } }
                    .buttonStyle(DeskLink())
                }
              }
              if trouble.widespread {
                VStack(alignment: .leading, spacing: 4) {
                  Problem("Couldn’t load your reading. Check your connection and try again.")
                  Button("Try again", action: refresh).buttonStyle(DeskLink())
                }
              }
              reports.id(period)
              Button("Open the quiet display") {
                visit(AccountReader.root.appending(path: "display"))
              }.buttonStyle(DeskLink())
            }
          }
          .frame(maxWidth: 660, alignment: .leading)
          .padding()
          .frame(maxWidth: .infinity)
          .id(revision).id(owner)
          .environment(trouble).environment(\.refreshRoom, refresh)
        }.scrollEdgeEffectStyle(.hard, for: .top)
          .refreshable { refresh() }
          .onChange(of: phase) { _, value in
            if value == .active && date != RoomDate() { refresh() }
          }
          .onReceive(
            NotificationCenter.default.publisher(
              for: UIApplication.significantTimeChangeNotification)
          ) { _ in
            refresh()
          }
          .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
              Button(
                dictionary ? "Your reading" : "Dictionary",
                systemImage: dictionary ? "chart.bar" : "character.book.closed"
              ) {
                dictionary.toggle()
              }.labelStyle(.titleOnly)
            }
          }
      } else {
        SignedOutBlank("Sign in to see your reading", systemImage: "book.closed")
      }
    }
    .onPaper().navigationTitle(dictionary ? "Dictionary" : "Your reading")
  }

  private func refresh() {
    date = RoomDate()
    trouble.failed = []
    revision = UUID()
  }

  @ViewBuilder private var reports: some View {
    let args = date.arguments(period)
    RoomPanel("Reading time", "stats:readingRoom", args) { (report: RoomTime) in
      RoomRhythm(report: report, period: period, visit: visit)
    }
    RoomPanel(
      "Estimated pages", "readingPages:overview",
      [
        "today": date.today, "timeZone": date.zone, "days": period.days,
      ]
    ) { (pages: RoomPages) in
      RoomGoal(pages: pages, period: period, refresh: refresh)
    }
    RoomPanel("Reading habits", "readingHabits:readingHabits", args) { (habits: RoomHabits) in
      habits.report
    }
    RoomPanel("Topics", "stats:readingTopics", args) { (topics: [RoomTopic]) in
      RoomTopics(topics: topics, visit: visit)
    }
    RoomPanel("Topic suggestions", "tagMerge:pending", [:]) { (merges: [RoomMerge]) in
      if let suggestion = merges.first {
        RoomMergeChoice(suggestion: suggestion, refresh: refresh)
      }
    }
    RoomPanel("Where you linger", "readingHabits:readingLinger", args) { (linger: RoomLinger) in
      linger.report
    }
    RoomPanel("Marks and notes", "stats:readingEngagement", args) { (activity: RoomActivity) in
      activity.report(open: open, visit: visit)
    }
  }
}

@MainActor @Observable final class RoomTrouble {
  var failed = Set<String>()
  var widespread: Bool { failed.count > 2 }
}

extension EnvironmentValues {
  @Entry var refreshRoom: @MainActor () -> Void = {}
}

@MainActor @Observable final class RoomLoad<Value: Decodable> {
  private(set) var value: Value?
  private(set) var failure: String?

  func fetch(_ request: () async throws -> Value) async {
    guard value == nil else { return }
    failure = nil
    do {
      let loaded = try await request()
      try Task.checkCancellation()
      value = loaded
    } catch {
      if !Task.isCancelled { failure = error.plain }
    }
  }
}

struct RoomPanel<Value: Decodable, Content: View>: View {
  @Environment(AccountReader.self) private var account
  let title: String
  let path: String
  let args: [String: Any]
  let content: (Value) -> Content
  @Environment(RoomTrouble.self) private var trouble: RoomTrouble?
  @State private var load = RoomLoad<Value>()
  @State private var attempt = 0

  init(
    _ title: String, _ path: String, _ args: [String: Any],
    @ViewBuilder content: @escaping (Value) -> Content
  ) {
    self.title = title
    self.path = path
    self.args = args
    self.content = content
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      if let value = load.value {
        content(value)
      } else if let failure = load.failure {
        if trouble?.widespread != true {
          VStack(alignment: .leading) {
            Text("Couldn’t load \(title.lowercased()).").font(.headline)
            Text(failure).foregroundStyle(DeskColor.muted)
            Button("Try again") { attempt += 1 }.buttonStyle(RoomyButton())
          }
        }
      } else {
        ProgressView(title)
      }
    }
    .task(id: attempt) {
      await load.fetch { try await account.query(path, args) }
      if load.failure == nil {
        trouble?.failed.remove(title)
      } else {
        trouble?.failed.insert(title)
      }
    }
  }
}

struct RoomSection<Content: View>: View {
  let title: String
  @ViewBuilder let content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Divider()
      Text(title).font(.system(.title2, design: .serif, weight: .semibold)).accessibilityAddTraits(
        .isHeader)
      content()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct RoomArticle: View {
  @Environment(AccountReader.self) private var account
  let title: String
  let place: Notebook.Place
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @State private var loading = false
  @State private var failure: String?

  var body: some View {
    VStack(alignment: .leading) {
      Button {
        loading = true
      } label: {
        HStack {
          Text(title).multilineTextAlignment(.leading)
          if loading { ProgressView() }
        }
      }.buttonStyle(RoomyButton()).disabled(loading)
      if let failure {
        Text(failure).foregroundStyle(DeskColor.muted)
        Button("Try again") { loading = true }.buttonStyle(RoomyButton())
      }
    }
    .task(id: loading) {
      guard loading else { return }
      defer { loading = false }
      failure = nil
      do {
        var story = try await account.readArticle(place.article, unit: place.unit)
        try Task.checkCancellation()
        story.position = place.index(in: story)
        open(story)
      } catch {
        if !Task.isCancelled { failure = error.plain }
      }
    }
  }
}
