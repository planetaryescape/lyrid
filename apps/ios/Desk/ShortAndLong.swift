import SwiftUI

extension RoomTime.Split {
  var total: Int { short + middle + long }

  func percent(_ part: Int) -> Int {
    total > 0 ? Int((Double(part) / Double(total) * 100).rounded()) : 0
  }

  var summary: String {
    guard total > 0 else { return "No reads" }
    return
      "\(percent(short))% short · \(percent(long))% long · \(total) \(total == 1 ? "read" : "reads")"
  }
}

struct ShortAndLong: View {
  let weekday: RoomTime.Split
  let weekend: RoomTime.Split

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Short against long").font(.headline).accessibilityAddTraits(.isHeader)
      Text("Short is 10 minutes or less, long is 20 or more. In between isn’t drawn.")
        .font(.footnote).foregroundStyle(DeskColor.muted)
      row("Weekdays", weekday)
      row("Weekends", weekend)
    }
  }

  private func row(_ name: String, _ split: RoomTime.Split) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(name).font(.subheadline)
      if split.total > 0 {
        GeometryReader { proxy in
          HStack(spacing: 0) {
            DeskColor.ink.opacity(0.8).frame(width: width(split.short, split, proxy))
            DeskColor.ink.opacity(0.28).frame(width: width(split.long, split, proxy))
            Spacer(minLength: 0)
          }
        }
        .frame(height: 8).background(DeskColor.chip).clipShape(.rect(cornerRadius: 4))
        .accessibilityHidden(true)
      }
      Text(split.summary).font(.footnote).monospacedDigit().foregroundStyle(DeskColor.muted)
    }
    .accessibilityElement(children: .combine)
  }

  private func width(_ part: Int, _ split: RoomTime.Split, _ proxy: GeometryProxy) -> CGFloat {
    proxy.size.width * CGFloat(part) / CGFloat(split.total)
  }
}
