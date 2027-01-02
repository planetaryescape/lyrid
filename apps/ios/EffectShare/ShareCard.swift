import SwiftUI

@MainActor @Observable final class ShareSave {
  enum Stage: Equatable {
    case working
    case saved(String)
    case queued(String)
    case failed(String)
  }

  var stage = Stage.working
  var title = ""
  var source = ""
  var openURL: URL?
  @ObservationIgnored var close: () -> Void = {}
  @ObservationIgnored var open: () -> Void = {}

  var heading: String {
    switch stage {
    case .working: "Saving"
    case .saved: "Saved"
    case .queued: "Queued"
    case .failed: "Not saved"
    }
  }

  var detail: String {
    switch stage {
    case .working: "Saving to your library…"
    case .saved(let note), .queued(let note), .failed(let note): note
    }
  }

  var finished: Bool {
    if case .working = stage { return false }
    return true
  }
}

struct ShareCard: View {
  let save: ShareSave
  private let paper = Color(red: 0xfa / 255, green: 0xf8 / 255, blue: 0xf5 / 255)
  private let ink = Color(red: 0x1d / 255, green: 0x1b / 255, blue: 0x19 / 255)
  private let muted = Color(red: 0x6b / 255, green: 0x62 / 255, blue: 0x59 / 255)
  private let line = Color(red: 0xe6 / 255, green: 0xe0 / 255, blue: 0xd8 / 255)

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          Text("Lyrid Effect")
            .font(.system(.headline, design: .serif, weight: .regular))
          Spacer()
          Button(action: save.close) {
            Image(systemName: "xmark")
              .font(.body.weight(.medium))
              .frame(width: 44, height: 44)
              .background(Color.black.opacity(0.05), in: .circle)
          }
          .accessibilityLabel("Close")
        }
        Spacer(minLength: 24)
        VStack(alignment: .leading, spacing: 10) {
          Text(save.heading)
            .font(.system(.title3, design: .serif))
            .italic()
            .foregroundStyle(ink)
          if !save.title.isEmpty {
            Text(save.title)
              .font(.system(.largeTitle, design: .serif, weight: .light))
              .foregroundStyle(ink)
              .lineLimit(5)
              .minimumScaleFactor(0.7)
          }
          if !save.source.isEmpty {
            Text(save.source)
              .font(.subheadline)
              .foregroundStyle(muted)
          }
          Text(save.detail)
            .font(.subheadline)
            .foregroundStyle(muted)
            .fixedSize(horizontal: false, vertical: true)
          if !save.finished {
            ProgressView()
              .tint(ink)
              .padding(.top, 6)
          }
        }
        .padding(.leading, 18)
        .overlay(alignment: .topLeading) {
          Capsule().fill(ink).frame(width: 2)
        }
        Spacer(minLength: 24)
        if save.finished {
          VStack(spacing: 8) {
            if save.openURL != nil {
              Button("Open Lyrid Effect", action: save.open)
                .font(.body.weight(.medium))
                .foregroundStyle(paper)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(ink, in: .rect(cornerRadius: 8))
            }
            Button("Close", action: save.close)
              .font(.subheadline)
              .foregroundStyle(muted)
              .frame(minHeight: 44)
          }
        }
      }
      .frame(maxWidth: 560)
      .padding(.horizontal, 24)
      .padding(.top, 20)
      .padding(.bottom, 16)
      .frame(maxWidth: .infinity, minHeight: 520, alignment: .topLeading)
    }
    .background(paper.ignoresSafeArea())
    .foregroundStyle(ink)
    .tint(ink)
  }
}
