import SwiftUI

struct LyridShowerStatus: Equatable, Sendable {
  let active: Bool
  let peak: Bool
  let daysUntilPeak: Int
  let badge: String?
  let sentence: String
}

enum LyridShower {
  static func status(on date: Date = Date(), calendar: Calendar = .current) -> LyridShowerStatus {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    let year = parts.year ?? 2026
    let month = parts.month ?? 1
    let day = parts.day ?? 1

    if month == 4 && (day == 21 || day == 22) {
      return LyridShowerStatus(
        active: true, peak: true, daysUntilPeak: 0, badge: "Lyrid peak",
        sentence: "The Lyrids peak tonight. Look toward Lyra after midnight.")
    }

    if month == 4 && (16...25).contains(day) {
      let days = day < 21 ? 21 - day : 0
      return LyridShowerStatus(
        active: true, peak: false, daysUntilPeak: days, badge: "Lyrids active",
        sentence: "The Lyrids are active this week. Look toward Lyra after midnight.")
    }

    let today = calendar.startOfDay(for: date)
    var target =
      calendar.date(from: DateComponents(year: year, month: 4, day: 22)) ?? today
    if today > target {
      target = calendar.date(from: DateComponents(year: year + 1, month: 4, day: 22)) ?? today
    }
    let days = max(0, calendar.dateComponents([.day], from: today, to: target).day ?? 0)
    let unit = days == 1 ? "day" : "days"
    return LyridShowerStatus(
      active: false, peak: false, daysUntilPeak: days, badge: nil,
      sentence: "\(days) \(unit) until the next April peak.")
  }
}

struct LyridSky: View {
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var first = false
  @State private var second = false

  var body: some View {
    GeometryReader { proxy in
      ZStack {
        streak(
          active: first, start: CGPoint(x: proxy.size.width * 0.54, y: 24), length: 108,
          travel: 150)
        streak(
          active: second, start: CGPoint(x: proxy.size.width * 0.7, y: 66), length: 76,
          travel: 120)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .frame(height: 220)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
    .task {
      guard !still else { return }
      try? await Task.sleep(for: .milliseconds(350))
      withAnimation(.easeOut(duration: 2.0)) { first = true }
      try? await Task.sleep(for: .milliseconds(900))
      withAnimation(.easeOut(duration: 1.8)) { second = true }
    }
  }

  private func streak(active: Bool, start: CGPoint, length: CGFloat, travel: CGFloat) -> some View {
    Capsule()
      .fill(
        LinearGradient(
          colors: [.clear, DeskColor.ink.opacity(0.22)], startPoint: .leading, endPoint: .trailing)
      )
      .frame(width: length, height: 1.4)
      .rotationEffect(.degrees(38))
      .position(
        x: start.x + (active ? travel : 0),
        y: start.y + (active ? travel * 0.78 : 0))
      .opacity(active ? 0 : 0.9)
  }
}

struct AboutLyrid: View {
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var pulse = 0
  @State private var streaking = false
  private let status = LyridShower.status()

  private let stars: [(x: CGFloat, y: CGFloat, r: CGFloat, bright: Bool)] = [
    (0.22, 0.34, 3.2, true),
    (0.33, 0.47, 1.8, false),
    (0.42, 0.59, 1.7, false),
    (0.56, 0.44, 1.9, false),
    (0.51, 0.79, 2.0, false),
    (0.65, 0.66, 2.0, false),
  ]

  var body: some View {
    PaperForm {
      Section {
        Button {
          Feedback.shared.tap()
          pulse += 1
          guard !still else { return }
          streaking = false
          withAnimation(.easeOut(duration: 1.15)) { streaking = true }
        } label: {
          VStack(alignment: .leading, spacing: 10) {
            ZStack {
              RoundedRectangle(cornerRadius: 12)
                .fill(Color(red: 0.08, green: 0.095, blue: 0.14))
              GeometryReader { proxy in
                let w = proxy.size.width
                let h = proxy.size.height
                Path { path in
                  let pts = stars.map { CGPoint(x: w * $0.x, y: h * $0.y) }
                  path.move(to: pts[0])
                  path.addLine(to: pts[1])
                  path.addLine(to: pts[2])
                  path.addLine(to: pts[4])
                  path.addLine(to: pts[5])
                  path.addLine(to: pts[3])
                  path.addLine(to: pts[2])
                }
                .stroke(Color(red: 0.49, green: 0.61, blue: 0.96).opacity(0.3), lineWidth: 1)

                ForEach(Array(stars.enumerated()), id: \.offset) { _, star in
                  Circle()
                    .fill(
                      star.bright
                        ? Color(red: 0.96, green: 0.95, blue: 0.92)
                        : Color(red: 0.72, green: 0.8, blue: 1.0)
                    )
                    .frame(width: star.r * 2, height: star.r * 2)
                    .position(x: w * star.x, y: h * star.y)
                }

                if pulse > 0 {
                  Capsule()
                    .fill(
                      LinearGradient(
                        colors: [.clear, Color(red: 0.96, green: 0.95, blue: 0.92)],
                        startPoint: .leading, endPoint: .trailing)
                    )
                    .frame(width: 72, height: 1.8)
                    .rotationEffect(.degrees(38))
                    .position(
                      x: w * (streaking ? 0.88 : 0.62),
                      y: h * (streaking ? 0.82 : 0.18))
                    .opacity(streaking ? 0 : 1)
                    .id(pulse)
                }
              }
            }
            .frame(height: 112)
            HStack {
              Text("Lyra radiant · 18h 04m +34°")
              Spacer()
              Text(pulse > 0 ? "Meteor sent" : "Tap to watch")
            }
            .font(.caption)
            .foregroundStyle(DeskColor.muted)
          }
          .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Send a Lyrid meteor across the sky")
      }

      Section("What is a Lyrid?") {
        Text(
          "Every April, Earth crosses the dust trail left by comet C/1861 G1 Thatcher. Around 21 and 22 April, meteors seem to radiate from the constellation Lyra. Observers have recorded the Lyrids since 687 BC, making them one of the oldest known meteor showers."
        )
        Text(
          "Lyrid is a quiet reading desk by Planetary Escape. Open it with five minutes or an hour, read without a feed, and keep your notes beside the text."
        )
        Text(status.sentence).foregroundStyle(DeskColor.muted)
      }

      Section {
        Link(
          "Source code on GitHub",
          destination: URL(string: "https://github.com/planetaryescape/lyrid")!)
        LabeledContent(
          "Version",
          value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.2")
        LabeledContent(
          "Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—")
      }
    }
    .navigationTitle("About Lyrid")
    .navigationBarTitleDisplayMode(.inline)
  }
}
