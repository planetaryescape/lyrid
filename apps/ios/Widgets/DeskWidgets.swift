import AppIntents
import SwiftUI
import WidgetKit

@main struct DeskWidgets: WidgetBundle {
  var body: some Widget {
    ContinueWidget()
    TimeWidget()
    ListenControl()
    DeskControl()
  }
}

struct GlanceEntry: TimelineEntry {
  let date: Date
  let glance: DeskGlance
}

struct GlanceProvider: TimelineProvider {
  static let sample = DeskGlance(
    current: DeskGlance.Piece(
      id: UUID(), title: "The case for reading slowly", source: "Marginalia", minutes: 12,
      progress: 0.4))

  func placeholder(in context: Context) -> GlanceEntry {
    entry(Self.sample)
  }

  private func entry(_ glance: DeskGlance) -> GlanceEntry {
    DeskLook.shared.follow()
    return GlanceEntry(date: .now, glance: glance)
  }

  func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
    let saved = DeskGlance.read()
    completion(entry(context.isPreview && saved.current == nil ? Self.sample : saved))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
    completion(Timeline(entries: [entry(.read())], policy: .never))
  }
}

struct ContinueWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "xyz.planetaryescape.Marginalia.continue", provider: GlanceProvider())
    { entry in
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
    StaticConfiguration(kind: "xyz.planetaryescape.Marginalia.time", provider: GlanceProvider()) {
      _ in
      TimeView()
    }
    .configurationDisplayName("How much time?")
    .description("Choose the time you have. Your desk offers one piece that fits.")
    .supportedFamilies([.systemMedium])
  }
}

struct ListenControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "xyz.planetaryescape.Marginalia.listen") {
      ControlWidgetButton(action: ListenIntent()) {
        Label("Read aloud", systemImage: "headphones")
      }
    }
    .displayName("Read aloud")
    .description("Reads your current article aloud. Tap again to pause.")
  }
}

struct DeskControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "xyz.planetaryescape.Marginalia.desk") {
      ControlWidgetButton(action: OpenDeskIntent()) {
        Label("Reading desk", systemImage: "book")
      }
    }
    .displayName("Reading desk")
    .description("Opens your desk.")
  }
}
