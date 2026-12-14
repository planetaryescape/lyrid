import AVFoundation
import SwiftUI

@MainActor @Observable final class VoiceChoice {
  let voices: [VoiceCatalogue.Voice]
  private(set) var selected: String
  private(set) var saving = false
  private(set) var failed: String?

  init(_ catalogue: VoiceCatalogue) {
    voices = catalogue.voices
    selected = catalogue.selected
  }

  func choose(_ id: String, _ account: AccountReader) async -> Bool {
    guard !saving, id != selected, let owner = account.owner else { return false }
    let before = selected
    (selected, saving, failed) = (id, true, nil)
    defer { saving = false }
    do {
      try await account.send("userSettings:setSpeechVoice", ["voice": id])
      return account.owner == owner
    } catch {
      (selected, failed) = (before, id)
      return false
    }
  }
}

struct VoicePicker: View {
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @Environment(Library.self) private var library
  @State private var choice: VoiceChoice
  @State private var samples = VoiceSamples()
  @State private var keyring = ProviderKeyring()
  @State private var source: VoiceSamples.Source?
  private let changed: (String) -> Void

  init(_ catalogue: VoiceCatalogue, changed: @escaping (String) -> Void) {
    _choice = State(initialValue: VoiceChoice(catalogue))
    self.changed = changed
  }

  private var keyless: Bool { keyring.loaded && keyring.ending("openrouter") == nil }

  var body: some View {
    PaperForm {
      Section {
        ForEach(choice.voices) { voice in row(voice) }
        if let failed = choice.failed {
          Problem("Couldn’t change the voice. Check your connection.")
          Button("Try again") { choose(failed) }
        }
        if let failure = samples.failure {
          Problem(failure.text)
          if let source {
            Button("Try the sample again") {
              samples.toggle(failure.voice, source, account, player)
            }
          }
        }
      } footer: {
        Text(note).foregroundStyle(DeskColor.muted)
      }
      .disabled(keyless)
      if keyless {
        Section {
          NavigationLink("Add an OpenRouter key") {
            ProviderKeys { await keyring.load(account) }
          }
        } footer: {
          Text("These voices need your own OpenRouter key. The device voice works without one.")
            .foregroundStyle(DeskColor.muted)
        }
      }
    }
    .navigationTitle("Account voice")
    .task { await keyring.load(account) }
    .onAppear {
      source = VoiceSamples.Source.from(player, library.stories, owner: account.owner)
    }
    .onDisappear { samples.leave(player) }
    .onChange(of: account.owner) { samples.silence() }
    .onChange(of: player.playing) { _, playing in if playing { samples.listenStarted() } }
    .onReceive(
      NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
        .receive(on: DispatchQueue.main)
    ) { _ in samples.silence() }
  }

  private var note: String {
    let sample =
      source == nil
      ? "Open an article from your account once to hear samples here."
      : "A sample reads from the paragraph you are on."
    return
      "\(sample) Listening uses your OpenRouter key, about 3 cents an hour. Your Quick answers model prepares each passage first, for a small extra charge. The article itself stays the same. A new voice starts the next time you press Listen."
  }

  private func row(_ voice: VoiceCatalogue.Voice) -> some View {
    let chosen = choice.selected == voice.id
    let sampling = samples.voice == voice.id
    return HStack(spacing: 8) {
      Button {
        choose(voice.id)
      } label: {
        HStack(spacing: 12) {
          Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
            .foregroundStyle(chosen ? DeskColor.ink : DeskColor.muted).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 2) {
            Text(voice.name).fontWeight(chosen ? .semibold : .regular)
            Text(voice.character).font(.footnote).foregroundStyle(DeskColor.muted)
          }
          Spacer(minLength: 0)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
      }
      .disabled(choice.saving)
      .accessibilityAddTraits(chosen ? .isSelected : [])
      if let source {
        Button {
          samples.toggle(voice.id, source, account, player)
        } label: {
          Group {
            if sampling && !samples.speaking {
              ProgressView()
            } else {
              Image(systemName: sampling ? "stop.fill" : "play.fill")
            }
          }
          .foregroundStyle(DeskColor.soft).frame(width: 44, height: 44)
          .contentShape(Rectangle())
        }
        .accessibilityLabel(
          sampling ? "Stop the \(voice.name) sample" : "Play a sample of \(voice.name)")
      }
    }
    .buttonStyle(.plain)
  }

  private func choose(_ id: String) {
    Feedback.shared.tap()
    Task { if await choice.choose(id, account) { changed(id) } }
  }
}
