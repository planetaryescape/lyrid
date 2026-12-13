import SwiftUI
import WidgetKit

struct ContinueView: View {
  @Environment(\.widgetFamily) private var family
  let piece: DeskGlance.Piece?

  var body: some View {
    Group {
      switch family {
      case .accessoryInline: inline
      case .accessoryCircular: circle
      case .accessoryRectangular: lockScreen
      default: card
      }
    }
    .widgetURL(piece.map { DeskErrand.story($0.id).url } ?? DeskErrand.desk.url)
    .containerBackground(DeskColor.page, for: .widget)
  }

  private func left(_ piece: DeskGlance.Piece) -> String {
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
          .foregroundStyle(DeskColor.muted)
        Text(piece.title)
          .font(.system(family == .systemSmall ? .headline : .title2, design: .serif))
          .foregroundStyle(DeskColor.ink).lineLimit(family == .systemSmall ? 4 : 2)
          .minimumScaleFactor(0.85).padding(.top, 6).widgetAccentable().privacySensitive()
        Spacer(minLength: 8)
        HStack(alignment: .lastTextBaseline, spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            if family != .systemSmall {
              Text(piece.source).lineLimit(1).privacySensitive()
            }
            Text(left(piece))
          }.font(.caption).foregroundStyle(DeskColor.pencil)
          Spacer(minLength: 0)
          Button(intent: ListenIntent()) {
            Image(systemName: "headphones").font(.footnote.weight(.semibold))
              .frame(width: 34, height: 34).background(DeskColor.chip, in: .circle)
          }
          .buttonStyle(.plain).foregroundStyle(DeskColor.soft)
          .accessibilityLabel("Read aloud")
        }
        if piece.progress > 0 {
          Capsule().fill(DeskColor.rule).frame(height: 3)
            .overlay(alignment: .leading) {
              GeometryReader { proxy in
                Capsule().fill(DeskColor.ink).frame(width: proxy.size.width * piece.progress)
              }
            }
            .padding(.top, 8).accessibilityElement().accessibilityLabel("Progress")
            .accessibilityValue(piece.progress.formatted(.percent.precision(.fractionLength(0))))
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text("Your desk is clear.").font(.system(.headline, design: .serif))
          .foregroundStyle(DeskColor.ink)
        Text("Share an article with Marginalia to read it offline.").font(.caption)
          .foregroundStyle(DeskColor.pencil)
      }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

struct TimeView: View {
  private static let choices = [(5, "5"), (10, "10"), (20, "20"), (30, "30+")]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("How much time do you have?")
        .font(.system(.title2, design: .serif)).foregroundStyle(DeskColor.ink)
        .minimumScaleFactor(0.8)
      Spacer(minLength: 8)
      HStack(spacing: 8) { ForEach(Self.choices, id: \.0, content: choice) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .widgetURL(DeskErrand.desk.url)
    .containerBackground(DeskColor.page, for: .widget)
  }

  private func choice(_ value: (minutes: Int, numeral: String)) -> some View {
    Link(destination: DeskErrand.time(value.minutes).url) {
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(value.numeral).font(.system(.title, design: .serif))
        Text("min").font(.caption2)
      }
      .foregroundStyle(DeskColor.ink).lineLimit(1).minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, minHeight: 52)
      .background(DeskColor.chip, in: .rect(cornerRadius: 8))
      .widgetAccentable()
    }
    .accessibilityLabel(value.minutes == 30 ? "30 minutes or more" : "\(value.minutes) minutes")
  }
}
