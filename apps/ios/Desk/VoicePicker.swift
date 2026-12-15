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
  @State private var choice: VoiceChoice
  @State private var samples = VoiceSamples()
  @State private var services = VoiceServices()
  @State private var loadFailed = false
  private let changed: (VoiceCatalogue) -> Void

  init(_ catalogue: VoiceCatalogue, changed: @escaping (VoiceCatalogue) -> Void) {
    _choice = State(initialValue: VoiceChoice(catalogue))
    self.changed = changed
  }

  private var keyless: Bool { !choice.voices.contains { $0.available != false } }

  var body: some View {
    PaperForm {
      Section {
        ForEach(choice.voices) { voice in row(voice) }
        if let failed = choice.failed {
          RetryRow(message: "Couldn’t change the voice. Check your connection.") { choose(failed) }
        }
        if let failure = samples.failure {
          Problem(failure.text)
          Button("Try the sample again") {
            samples.toggle(failure.voice, account, player)
          }
        }
      } footer: {
        Text(note).foregroundStyle(DeskColor.muted)
      }
      .disabled(keyless)
      if let problem = services.problem {
        Section {
          RetryRow(message: problem) { Task { await services.load(account) } }
        }
      }
      if loadFailed {
        Section {
          RetryRow(message: "Couldn’t update your voices.") { Task { await reload() } }
        }
      }
      if keyless {
        Section {
          Text(
            "Device voices work offline. Connect a voice or reading service below to use account voices."
          )
          .foregroundStyle(DeskColor.muted)
        }
      }
      if let list = services.list, !list.choices.isEmpty {
        Section {
          ForEach(list.choices, id: \.self) { provider in
            NavigationLink {
              VoiceServiceForm(services: services, provider: provider, changed: reload)
            } label: {
              let key = list.saved.first { $0.provider == provider }
              LabeledContent(
                SpeechServices.name(provider), value: key == nil ? "Connect" : "Connected")
            }
          }
          NavigationLink("Reading services") {
            ProviderKeys { await reload() }
          }
        } header: {
          Text("Voice services")
        } footer: {
          Text("OpenRouter voices are available in Reading services.").foregroundStyle(
            DeskColor.muted)
        }
      } else if keyless, services.list != nil {
        Section {
          NavigationLink("Reading services") {
            ProviderKeys { await reload() }
          }
        }
      }
    }
    .navigationTitle("Account voice")
    .task(id: account.owner) { await services.load(account) }
    .onDisappear { samples.leave(player) }
    .onChange(of: account.owner) { samples.listenStarted() }
    .onChange(of: player.playing) { _, playing in if playing { samples.listenStarted() } }
    .onReceive(
      NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
        .receive(on: DispatchQueue.main)
    ) { _ in samples.listenStarted() }
    .onReceive(
      NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)
        .receive(on: DispatchQueue.main)
    ) { event in
      if event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
      {
        samples.listenStarted()
      }
    }
  }

  private var note: String {
    "Each sample reads the same words. Your article stays private during previews. Your service may charge for samples and up to four clips ahead during playback. A new choice starts the next time you press Listen."
  }

  private func row(_ voice: VoiceCatalogue.Voice) -> some View {
    let chosen = choice.selected == voice.id && voice.available != false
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
            let rate =
              voice.centsPerHour.map {
                "About " + ($0 / 100).formatted(.currency(code: "USD")) + "/h"
              } ?? "Custom rate"
            Text(
              [voice.provider, voice.character, voice.available == false ? "Not connected" : rate]
                .compactMap { $0 }.joined(separator: " · ")
            )
            .font(.footnote).foregroundStyle(DeskColor.muted)
          }
          Spacer(minLength: 0)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
      }
      .disabled(choice.saving || voice.available == false)
      .accessibilityAddTraits(chosen ? .isSelected : [])
      if voice.available != false {
        Button {
          samples.toggle(voice.id, account, player)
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
    Task {
      if await choice.choose(id, account) {
        changed(VoiceCatalogue(selected: id, voices: choice.voices))
      }
    }
  }

  private func reload() async {
    loadFailed = false
    do {
      let catalogue: VoiceCatalogue = try await account.query("userSettings:getSpeechVoice")
      choice = VoiceChoice(catalogue)
      changed(catalogue)
    } catch {
      if !Task.isCancelled { loadFailed = true }
    }
  }
}
