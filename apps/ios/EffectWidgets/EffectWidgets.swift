import AppIntents
import SwiftUI
import WidgetKit

@main struct EffectWidgets: WidgetBundle {
  var body: some Widget {
    ContinueWidget()
    TimeWidget()
    ListenControl()
    DeskControl()
  }
}

struct GlanceEntry: TimelineEntry {
  let date: Date
  let glance: EffectGlance
}

struct GlanceProvider: TimelineProvider {
  static let sample = EffectGlance(
    current: EffectGlance.Piece(
      id: "sample", title: "The case for reading slowly", source: "Lyrid", minutes: 12,
      progress: 0.4))

  func placeholder(in context: Context) -> GlanceEntry {
    entry(Self.sample)
  }

  private func entry(_ glance: EffectGlance) -> GlanceEntry {
    EffectGlanceLook.shared.follow()
    return GlanceEntry(date: .now, glance: glance)
  }

  func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
    let saved = EffectGlance.read()
    completion(entry(context.isPreview && saved.current == nil ? Self.sample : saved))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
    completion(Timeline(entries: [entry(EffectGlance.read())], policy: .never))
  }
}

struct ContinueWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "xyz.planetaryescape.lyrid.effectui.continue", provider: GlanceProvider()
    ) { entry in
      ContinueView(piece: entry.glance.current)
    }
    .configurationDisplayName("Continue reading")
    .description("Your place in the piece you are reading.")
    .supportedFamilies([
      .systemSmall, .systemMedium, .accessoryInline, .accessoryCircular, .accessoryRectangular,
    ])
  }
}

struct TimeWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "xyz.planetaryescape.lyrid.effectui.time", provider: GlanceProvider()
    ) { _ in
      TimeView()
    }
    .configurationDisplayName("How much time?")
    .description("Choose the time you have. Your desk offers one piece that fits.")
    .supportedFamilies([.systemMedium])
  }
}

struct ListenControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "xyz.planetaryescape.lyrid.effectui.listen") {
      ControlWidgetButton(action: ListenIntent()) {
        Label("Read aloud", systemImage: "headphones")
      }
    }
    .displayName("Read aloud")
    .description("Opens Lyrid Effect to read your current article aloud.")
  }
}

struct DeskControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "xyz.planetaryescape.lyrid.effectui.desk") {
      ControlWidgetButton(action: OpenDeskIntent()) {
        Label("Reading desk", systemImage: "book")
      }
    }
    .displayName("Reading desk")
    .description("Opens your desk.")
  }
}

struct ContinueView: View {
  @Environment(\.widgetFamily) private var family
  let piece: EffectGlance.Piece?

  var body: some View {
    Group {
      switch family {
      case .accessoryInline: inline
      case .accessoryCircular: circle
      case .accessoryRectangular: lockScreen
      default: card
      }
    }
    .widgetURL(piece.map { EffectGlanceLink.story($0.id) } ?? EffectGlanceLink.desk)
    .containerBackground(EffectGlanceColor.page, for: .widget)
  }

  private func left(_ piece: EffectGlance.Piece) -> String {
    piece.progress > 0 ? "\(piece.minutes) min left" : "\(piece.minutes) min"
  }

  @ViewBuilder private var inline: some View {
    if let piece {
      Label("\(left(piece)) · \(piece.title)", systemImage: "book").privacySensitive()
    } else {
      Label("How much time do you have?", systemImage: "book")
    }
  }

  private var circle: some View {
    Gauge(value: piece?.progress ?? 0) {
      Image(systemName: "book")
    } currentValueLabel: {
      if let piece { Text("\(piece.minutes)") } else { Image(systemName: "book") }
    }
    .gaugeStyle(.accessoryCircularCapacity)
    .widgetAccentable()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(piece.map { "Continue reading. \(left($0))" } ?? "Open your desk")
  }

  @ViewBuilder private var lockScreen: some View {
    if let piece {
      VStack(alignment: .leading, spacing: 2) {
        Text(piece.title).font(.system(.headline, design: .serif)).lineLimit(2)
          .privacySensitive().widgetAccentable()
        Text("\(left(piece)) · \(piece.source)").font(.caption).lineLimit(1)
          .foregroundStyle(.secondary).privacySensitive()
      }.frame(maxWidth: .infinity, alignment: .leading)
    } else {
      Text("How much time do you have?").font(.system(.headline, design: .serif))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  @ViewBuilder private var card: some View {
    if let piece {
      VStack(alignment: .leading, spacing: 0) {
        Text(piece.progress > 0 ? "Continue" : "Read next")
          .font(.caption2.weight(.medium)).textCase(.uppercase).tracking(0.9)
          .foregroundStyle(EffectGlanceColor.muted)
        Text(piece.title)
          .font(.system(family == .systemSmall ? .headline : .title2, design: .serif))
          .foregroundStyle(EffectGlanceColor.ink).lineLimit(family == .systemSmall ? 4 : 2)
          .minimumScaleFactor(0.85).padding(.top, 6).widgetAccentable().privacySensitive()
        Spacer(minLength: 8)
        HStack(alignment: .lastTextBaseline, spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            if family != .systemSmall {
              Text(piece.source).lineLimit(1).privacySensitive()
            }
            Text(left(piece))
          }.font(.caption).foregroundStyle(EffectGlanceColor.pencil)
          Spacer(minLength: 0)
          Button(intent: ListenIntent()) {
            Image(systemName: "headphones").font(.footnote.weight(.semibold))
              .frame(width: 34, height: 34).background(EffectGlanceColor.chip, in: .circle)
          }
          .buttonStyle(.plain).foregroundStyle(EffectGlanceColor.soft)
          .accessibilityLabel("Read aloud")
        }
        if piece.progress > 0 {
          Capsule().fill(EffectGlanceColor.rule).frame(height: 3)
            .overlay(alignment: .leading) {
              GeometryReader { proxy in
                Capsule().fill(EffectGlanceColor.ink)
                  .frame(width: proxy.size.width * piece.progress)
              }
            }
            .padding(.top, 8).accessibilityElement().accessibilityLabel("Progress")
            .accessibilityValue(piece.progress.formatted(.percent.precision(.fractionLength(0))))
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text("Your desk is clear.").font(.system(.headline, design: .serif))
          .foregroundStyle(EffectGlanceColor.ink)
        Text("Read an article in Lyrid Effect to pick up here.").font(.caption)
          .foregroundStyle(EffectGlanceColor.pencil)
      }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

struct TimeView: View {
  private static let choices = [(5, "5"), (10, "10"), (20, "20"), (30, "30+")]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("How much time do you have?")
        .font(.system(.title2, design: .serif)).foregroundStyle(EffectGlanceColor.ink)
        .minimumScaleFactor(0.8)
      Spacer(minLength: 8)
      HStack(spacing: 8) { ForEach(Self.choices, id: \.0, content: choice) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .widgetURL(EffectGlanceLink.desk)
    .containerBackground(EffectGlanceColor.page, for: .widget)
  }

  private func choice(_ value: (minutes: Int, numeral: String)) -> some View {
    Link(destination: EffectGlanceLink.time(value.minutes)) {
      VStack(spacing: 0) {
        Text(value.numeral).font(.system(.title, design: .serif))
        Text("min").font(.caption2)
      }
      .foregroundStyle(EffectGlanceColor.ink).lineLimit(1).minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, minHeight: 52)
      .background(EffectGlanceColor.chip, in: .rect(cornerRadius: 8))
      .widgetAccentable()
    }
    .accessibilityLabel(value.minutes == 30 ? "30 minutes or more" : "\(value.minutes) minutes")
  }
}
