import AVFoundation
import NaturalLanguage
import SwiftUI

enum DeviceVoices {
  static let preference = "deviceVoiceID"

  static var installed: [AVSpeechSynthesisVoice] {
    AVSpeechSynthesisVoice.speechVoices().filter { $0.voiceTraits.isEmpty }
  }

  static func language(for excerpt: String, preferred: String) -> String {
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(String(excerpt.prefix(1500)))
    guard let language = recognizer.dominantLanguage,
      (recognizer.languageHypotheses(withMaximum: 1)[language] ?? 0) >= 0.65
    else { return preferred }
    let code = language.rawValue
    if preferred.lowercased().hasPrefix(code.lowercased()) { return preferred }
    return Locale.preferredLanguages.first {
      $0.lowercased().hasPrefix(code.lowercased())
    } ?? code
  }

  static func best(for excerpt: String, selected: String) -> AVSpeechSynthesisVoice? {
    if !selected.isEmpty, let preferred = AVSpeechSynthesisVoice(identifier: selected) {
      return preferred
    }
    let language = language(for: excerpt, preferred: AVSpeechSynthesisVoice.currentLanguageCode())
    let fallback = AVSpeechSynthesisVoice(language: language)
    let matches = installed.filter {
      $0.language.split(separator: "-").first == language.split(separator: "-").first
    }
    return matches.max { a, b in
      let x = (
        a.quality.rawValue, a.language == language ? 1 : 0,
        a.identifier == fallback?.identifier ? 1 : 0
      )
      let y = (
        b.quality.rawValue, b.language == language ? 1 : 0,
        b.identifier == fallback?.identifier ? 1 : 0
      )
      return x < y
    } ?? fallback
  }

  static func choices(
    _ voices: [AVSpeechSynthesisVoice], preferred: [String] = Locale.preferredLanguages
  ) -> [InstalledVoiceChoice] {
    func order(_ voice: AVSpeechSynthesisVoice) -> (Int, Int, Int, String, String) {
      let language = voice.language.split(separator: "-").first
      let rank = preferred.firstIndex { $0.split(separator: "-").first == language }
      let region = preferred.firstIndex(of: voice.language)
      return (
        rank ?? preferred.count, -voice.quality.rawValue, region ?? preferred.count,
        voice.language, voice.name
      )
    }
    return voices.sorted { order($0) < order($1) }.map { voice in
      let locale = Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language
      let tier: String? =
        switch voice.quality {
        case .premium: "Premium"
        case .enhanced: "Enhanced"
        default: nil
        }
      let suffix = tier.flatMap { voice.name.localizedCaseInsensitiveContains($0) ? nil : $0 }
      return InstalledVoiceChoice(
        id: voice.identifier, name: voice.name,
        detail: [locale, suffix].compactMap { $0 }.joined(separator: " · "))
    }
  }

  static func utterance(_ text: String, voice: AVSpeechSynthesisVoice?, rate: Float)
    -> AVSpeechUtterance
  {
    let line = AVSpeechUtterance(string: text)
    line.voice = voice
    line.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * rate)
    line.postUtteranceDelay = 0.22 / Double(rate)
    return line
  }
}

@MainActor @Observable
final class VoicePreview: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  private var clip: AVAudioPlayer?
  private var request: Task<Void, Never>?
  private(set) var problem: String?
  var loading: Bool { request != nil }
  var clipActive: Bool { loading || clip != nil }
  private let speaker = AVSpeechSynthesizer()
  private var line: AVSpeechUtterance?
  var playing: Bool { line != nil || clipActive }

  override init() {
    super.init()
    speaker.usesApplicationAudioSession = false
    speaker.delegate = self
  }

  func play(selected: String, rate: Float) {
    stop()
    let text =
      "At six, the train pulled out of Johannesburg. ‘Did we leave the window open?’ she asked. He smiled, then turned back to the rain."
    if let local = EnglishVoice.selected(selected, for: text) {
      sample(voice: local, text: text, rate: rate)
      return
    }
    let voice = DeviceVoices.best(for: text, selected: selected)
    let sample = DeviceVoices.utterance(text, voice: voice, rate: rate)
    line = sample
    speaker.speak(sample)
  }

  private func sample(voice: EnglishVoice, text: String, rate: Float) {
    stop()
    request = Task { [weak self] in
      do {
        let bytes = try await EnglishSpeech.shared.render(text, with: voice)
        guard let self, !Task.isCancelled else { return }
        let audio = try AVAudioPlayer(data: bytes)
        audio.delegate = self
        audio.enableRate = true
        audio.rate = rate
        guard audio.prepareToPlay(), audio.play() else { throw ReaderError.service }
        clip = audio
        request = nil
      } catch {
        guard !Task.isCancelled else { return }
        self?.request = nil
        self?.problem = "Couldn’t play the sample. Try another voice."
      }
    }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in
      if clip === player {
        clip = nil
        if !flag { problem = "Playback stopped. Try another voice." }
      }
    }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    audioPlayerDidFinishPlaying(player, successfully: false)
  }

  func stop() {
    problem = nil
    request?.cancel()
    request = nil
    clip?.stop()
    clip = nil
    line = nil
    speaker.stopSpeaking(at: .immediate)
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in if line === utterance { line = nil } }
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in if line === utterance { line = nil } }
  }
}

struct InstalledVoiceChoice: Identifiable {
  let id: String
  let name: String
  let detail: String
  var available = true
}

struct InstalledVoiceList: View {
  let title: String
  let voices: [InstalledVoiceChoice]
  let selected: String
  let preview: VoicePreview
  let guidance: String
  let sample: (String) -> Void
  let choose: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var phase
  @Environment(Narrator.self) private var player
  @State private var search = ""
  @State private var sampling: String?

  private var results: [InstalledVoiceChoice] {
    let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
    if query.isEmpty { return voices }
    return voices.filter { "\($0.name) \($0.detail)".localizedStandardContains(query) }
  }

  var body: some View {
    PaperList {
      Section {
        ForEach(results) { voice in
          HStack {
            Button {
              preview.stop()
              if selected != voice.id { choose(voice.id) }
              dismiss()
            } label: {
              HStack {
                VStack(alignment: .leading, spacing: 4) {
                  Text(voice.name).foregroundStyle(DeskColor.ink)
                  Text(voice.detail).font(.subheadline).foregroundStyle(DeskColor.muted)
                  if sampling == voice.id, let problem = preview.problem {
                    Problem(problem)
                  }
                }
                Spacer(minLength: 4)
                if voice.id == selected {
                  Image(systemName: "checkmark").foregroundStyle(DeskColor.ink)
                    .accessibilityHidden(true)
                }
              }
              .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(voice.id == selected ? .isSelected : [])
            if voice.available {
              sampleButton(voice)
            }
          }
          .disabled(!voice.available)
        }
      } header: {
        if !results.isEmpty {
          Text(guidance).textCase(nil).foregroundStyle(DeskColor.muted)
        }
      }
    }
    .navigationTitle(title)
    .navigationBarTitleDisplayMode(.inline)
    .searching($search, prompt: "Find a voice")
    .overlay {
      if results.isEmpty { PaperBlank(search: search) }
    }
    .onDisappear { preview.stop() }
    .onChange(of: search) { preview.stop() }
    .onChange(of: phase) { if phase != .active { preview.stop() } }
    .onChange(of: player.rate) { preview.stop() }
    .onChange(of: player.playing) { if player.playing { preview.stop() } }
  }

  private func sampleButton(_ voice: InstalledVoiceChoice) -> some View {
    let active = sampling == voice.id && preview.playing
    let action = active ? (preview.loading ? "Cancel preview" : "Stop preview") : "Preview"
    return Button {
      if active {
        preview.stop()
      } else {
        player.pause()
        sampling = voice.id
        sample(voice.id)
      }
    } label: {
      Group {
        if active && preview.loading {
          ProgressView()
        } else {
          Image(systemName: active ? "stop.fill" : "speaker.wave.2")
        }
      }
      .foregroundStyle(DeskColor.soft)
      .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityIdentifier("voice.preview.\(voice.id)")
    .accessibilityLabel("\(action) \(voice.name)")
    .accessibilityValue(voice.detail)
  }
}

struct DeviceVoicePicker: View {
  @AppStorage(DeviceVoices.preference) private var selected = ""
  @Environment(Narrator.self) private var player
  let preview: VoicePreview
  @State private var voices = [InstalledVoiceChoice]()
  @Environment(\.scenePhase) private var phase

  var body: some View {
    let current = voices.first { $0.id == selected }
    NavigationLink {
      InstalledVoiceList(
        title: "Device voice", voices: voices, selected: selected, preview: preview,
        guidance: "Tap the speaker to listen. Tap a name to use that voice.",
        sample: { preview.play(selected: $0, rate: player.rate) },
        choose: {
          selected = $0
          player.chooseDeviceVoice($0)
        })
    } label: {
      LabeledContent("Device voice", value: current?.name ?? "Voice unavailable")
    }
    .accessibilityIdentifier("listen.deviceVoice")
    .onChange(of: player.rate) { preview.stop() }
    .onChange(of: player.playing) { if player.playing { preview.stop() } }
    .onChange(of: phase, initial: true) { _, phase in
      guard phase == .active else {
        preview.stop()
        return
      }
      voices =
        [
          InstalledVoiceChoice(
            id: "", name: "Automatic",
            detail: "Maeve for English, an installed voice for other languages")
        ]
        + EnglishVoice.allCases.map {
          InstalledVoiceChoice(id: $0.rawValue, name: $0.rawValue, detail: $0.accent)
        } + DeviceVoices.choices(DeviceVoices.installed)
    }
    Button {
      if preview.playing {
        preview.stop()
      } else {
        player.pause()
        preview.play(selected: selected, rate: player.rate)
      }
    } label: {
      if preview.playing && preview.loading {
        HStack(spacing: 10) {
          ProgressView()
          Text("Preparing preview…")
        }
      } else {
        Label(
          preview.playing ? "Stop preview" : "Preview device voice",
          systemImage: preview.playing ? "stop.fill" : "speaker.wave.2")
      }
    }
    .disabled(current == nil)
    if let problem = preview.problem {
      Problem(problem)
    }
  }
}
