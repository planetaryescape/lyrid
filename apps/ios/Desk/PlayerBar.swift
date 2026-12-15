import SwiftUI

struct PlayerBar: View {
  @Environment(Narrator.self) var player
  let story: Story
  let open: () -> Void

  var body: some View {
    VStack(spacing: 2) {
      if let failure = player.failure {
        HStack(alignment: .top, spacing: 8) {
          VStack(alignment: .leading, spacing: 4) {
            Problem(failure)
            if player.fromAccount {
              Button("Use device voice") { player.start(story, at: player.index) }
                .buttonStyle(DeskLink())
            } else {
              Button("Try again") { player.start(story, at: player.index) }
                .buttonStyle(DeskLink())
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Button("Dismiss", systemImage: "xmark") { player.failure = nil }
            .buttonStyle(RoomyIcon())
        }
        .padding(.top, 6)
      }
      HStack(spacing: 0) {
        Button(action: open) {
          VStack(alignment: .leading) {
            Text(story.title).font(.headline).lineLimit(1)
            Text(
              (player.preparing ? "Preparing · " : player.playing ? "" : "Paused · ")
                + "\(player.voiceName) · ¶\(player.index + 1) of \(story.paragraphs.count)"
            ).font(.caption)
              .foregroundStyle(DeskColor.muted)
          }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        Button("Previous paragraph", systemImage: "backward.end.fill") {
          player.previous()
        }
        .buttonStyle(RoomyIcon())
        Button(
          player.playing ? "Pause" : "Play",
          systemImage: player.playing ? "pause.fill" : "play.fill"
        ) { player.toggle() }
        .buttonStyle(RoomyIcon())
        Button("Next paragraph", systemImage: "forward.end.fill") { player.seek(player.index + 1) }
          .disabled(player.index == story.paragraphs.count - 1).buttonStyle(RoomyIcon())
        Menu {
          Text(player.voiceName)
          Button("Follow along", systemImage: "text.line.first.and.arrowtriangle.forward") {
            open()
            player.followRequest += 1
          }
          Section(player.natural ? "Speed" : "Speed from next paragraph") {
            ForEach(Narrator.speeds, id: \.self) { speed in
              Button("\(speed.formatted())×") {
                player.rate = speed
              }
            }
          }
          if player.fromAccount {
            Button("Use device voice", systemImage: "iphone") {
              player.start(story, at: player.index)
            }
          }
          Button("Stop listening", systemImage: "stop.fill") { player.stop() }
        } label: {
          Image(systemName: "ellipsis").frame(width: 44, height: 48).contentShape(Rectangle())
            .accessibilityLabel(
              "More listening options")
        }
      }
    }
    .buttonStyle(.plain).labelStyle(.iconOnly).padding(.leading, 20).padding(.trailing, 4).padding(
      .vertical, 6
    )
    .foregroundStyle(DeskColor.ink)
    .background(DeskColor.surface, in: .rect(cornerRadius: 10))
    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
  }
}
