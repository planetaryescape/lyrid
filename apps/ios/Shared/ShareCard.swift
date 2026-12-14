import SwiftUI

@MainActor @Observable final class ShareSave {
  enum Stage: Equatable {
    case saving
    case saved(String)
    case kept
    case failed(String)
  }

  var stage = Stage.saving
  var title = ""
  var source = ""
  @ObservationIgnored var close: () -> Void = {}
  @ObservationIgnored var read: (() -> Void)?
  @ObservationIgnored var undo: (() -> Void)?

  var heading: String {
    switch stage {
    case .saving: "Saving"
    case .saved: "Saved"
    case .kept: "Still saved"
    case .failed: "Not saved"
    }
  }

  var detail: String {
    switch stage {
    case .saving: source
    case .saved(let note): [source, note].filter { !$0.isEmpty }.joined(separator: "\n")
    case .kept: "Marginalia couldn’t remove this. Try again, or delete it in Downloads."
    case .failed(let reason): reason
    }
  }

  var finished: Bool {
    switch stage {
    case .saved, .kept: true
    case .saving, .failed: false
    }
  }

  func forget(_ remove: () throws -> Void) {
    do {
      try remove()
      close()
    } catch { stage = .kept }
  }
}

struct ShareCard: View {
  let save: ShareSave
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var drawn = false

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          HStack {
            Text("Marginalia").font(.system(.headline, design: .serif, weight: .regular))
            Spacer()
            Button("Close", systemImage: "xmark", action: save.close)
              .labelStyle(.iconOnly).font(.body.weight(.medium))
              .frame(width: 44, height: 44).background(DeskColor.chip, in: .circle)
          }
          Spacer()
          VStack(alignment: .leading, spacing: 12) {
            Text(save.heading).font(.system(.title3, design: .serif)).italic()
              .foregroundStyle(DeskColor.pencil).contentTransition(.opacity)
            if !save.title.isEmpty {
              Text(save.title).font(.system(.largeTitle, design: .serif, weight: .light))
                .lineLimit(5).minimumScaleFactor(0.7)
            }
            Text(save.detail).font(.subheadline).foregroundStyle(DeskColor.muted)
              .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.leading, 20)
          .overlay(alignment: .topLeading) {
            Capsule().fill(DeskColor.ink).frame(width: 2)
              .scaleEffect(y: drawn ? 1 : 0, anchor: .top)
          }
          .accessibilityElement(children: .combine)
          Spacer()
          if save.finished {
            VStack(spacing: 4) {
              if let read = save.read {
                Button("Read now", action: read).buttonStyle(ShareButton())
              }
              if let undo = save.undo {
                Button("Don’t keep this", action: undo)
                  .font(.subheadline).foregroundStyle(DeskColor.pencil).frame(minHeight: 44)
              }
            }
            .frame(maxWidth: .infinity).transition(.opacity)
          }
        }
        .frame(maxWidth: 560)
        .padding(.horizontal, 24).padding(.top, 20).padding(.bottom, 12)
        .frame(maxWidth: .infinity, minHeight: room.size.height)
        .background {
          Color.clear.contentShape(Rectangle())
            .onTapGesture { if save.stage != .saving { save.close() } }
            .accessibilityHidden(true)
        }
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .background(DeskColor.page.ignoresSafeArea())
    .foregroundStyle(DeskColor.ink).tint(DeskColor.ink)
    .animation(still ? nil : .easeOut(duration: 0.35), value: save.stage)
    .onChange(of: save.finished) { _, finished in
      withAnimation(still ? nil : .easeOut(duration: 0.5)) { drawn = finished }
    }
    .sensoryFeedback(.success, trigger: save.finished)
  }
}

private struct ShareButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.body.weight(.medium)).foregroundStyle(DeskColor.page)
      .frame(maxWidth: .infinity, minHeight: 52)
      .background(DeskColor.ink, in: .rect(cornerRadius: 8))
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}
