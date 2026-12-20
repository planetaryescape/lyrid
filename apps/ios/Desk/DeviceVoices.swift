import AVFoundation
import NaturalLanguage
import SwiftUI

enum DeviceVoices {
  static let preference = "deviceVoiceID"

  struct Unavailable: Error {}
  typealias Find = @Sendable (String, String) async throws -> AVSpeechSynthesisVoice?

  private static let queue = DispatchQueue(
    label: "xyz.planetaryescape.Marginalia.voices", qos: .userInitiated)

  static func lookup<Value: Sendable>(
    within timeout: Duration = .seconds(12), _ value: @escaping @Sendable () -> Value
  ) async throws -> Value {
    try Task.checkCancellation()
    let (stream, reply) = AsyncStream<Value>.makeStream()
    let work = DispatchWorkItem {
      reply.yield(value())
      reply.finish()
    }
    let deadline = Task {
      try await Task.sleep(for: timeout)
      reply.finish()
    }
    defer {
      work.cancel()
      deadline.cancel()
    }
    queue.async(execute: work)
    var iterator = stream.makeAsyncIterator()
    let result = await iterator.next()
    try Task.checkCancellation()
    guard let result else { throw Unavailable() }
    return result
  }

  static let find: Find = { text, selected in
    try await lookup { best(for: text, selected: selected) }
  }

  static func choices() async throws -> [InstalledVoiceChoice] {
    try await lookup { choices(installed) }
  }

  private static var installed: [AVSpeechSynthesisVoice] {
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

  private static func best(for excerpt: String, selected: String) -> AVSpeechSynthesisVoice? {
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

  private static func choices(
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
    #if DEBUG
      if ReadingAudioSession.muted { line.volume = 0 }
    #endif
    line.voice = voice
    line.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * rate)
    line.postUtteranceDelay = 0.22 / Double(rate)
    return line
  }
}

@MainActor @Observable
final class VoicePreview: NSObject, AVSpeechSynthesizerDelegate {
  private var clip: SpokenClip?
  private(set) var request: Task<Void, Never>?
  @ObservationIgnored var findVoice = DeviceVoices.find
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
    request = Task { [weak self, findVoice] in
      do {
        let voice = try await findVoice(text, selected)
        guard let self, !Task.isCancelled else { return }
        let sample = DeviceVoices.utterance(text, voice: voice, rate: rate)
        request = nil
        line = sample
        speaker.speak(sample)
      } catch {
        guard !Task.isCancelled else { return }
        self?.request = nil
        self?.problem = "The device voice didn’t respond. Try another voice."
      }
    }
  }

  private func sample(voice: EnglishVoice, text: String, rate: Float) {
    stop()
    request = Task { [weak self] in
      do {
        let bytes = try await EnglishSpeech.shared.render(text, with: voice)
        guard let self, !Task.isCancelled else { return }
        let sample = SpokenClip(bytes, rate: rate)
        sample.ended = { [weak self, weak sample] finished in
          guard let self, self.clip === sample else { return }
          self.stop()
          if !finished { self.problem = "Playback stopped. Try another voice." }
        }
        clip = sample
        try await sample.play()
        if !Task.isCancelled { request = nil }
      } catch {
        guard !Task.isCancelled else { return }
        self?.stop()
        self?.problem = "Couldn’t play the sample. Try another voice."
      }
    }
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

struct InstalledVoiceChoice: Identifiable, Sendable {
  let id: String
  let name: String
  let detail: String
  var available = true
}

@MainActor @Observable final class DeviceVoiceMenu {
  private(set) var voices = DeviceVoiceMenu.included
  private(set) var failed = false
  private(set) var request: Task<Void, Never>?
  static let included =
    [
      InstalledVoiceChoice(
        id: "", name: "Automatic",
        detail: "Maeve for English, an installed voice for other languages")
    ]
    + EnglishVoice.allCases.map {
      InstalledVoiceChoice(id: $0.rawValue, name: $0.rawValue, detail: $0.accent)
    }

  func refresh(
    _ load: @escaping @Sendable () async throws -> [InstalledVoiceChoice] = {
      try await DeviceVoices.choices()
    }
  ) {
    guard request == nil else { return }
    failed = false
    request = Task { [weak self] in
      defer { self?.request = nil }
      do {
        let found = try await load()
        self?.voices = Self.included + found
      } catch {
        self?.failed = true
      }
    }
  }
}

struct InstalledVoiceList: View {
  let title: String
  let menu: DeviceVoiceMenu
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
    let voices = menu.voices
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
      if menu.request != nil {
        ProgressView("Finding installed voices…")
      } else if menu.failed {
        VStack(alignment: .leading, spacing: 8) {
          Text("Couldn’t load installed voices. The four English voices are still available.")
          Button("Try again") { menu.refresh() }
        }
      }
    }
    .navigationTitle(title)
    .navigationBarTitleDisplayMode(.inline)
    .searching($search, prompt: "Find a voice")
    .overlay {
      if results.isEmpty && menu.request == nil && !menu.failed { PaperBlank(search: search) }
    }
    .onDisappear { preview.stop() }
    .onChange(of: search) { preview.stop() }
    .onChange(of: phase, initial: true) {
      if phase == .active { menu.refresh() } else { preview.stop() }
    }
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
  @State private var menu = DeviceVoiceMenu()
  @Environment(\.scenePhase) private var phase

  var body: some View {
    let current = menu.voices.first { $0.id == selected }
    let missing = menu.request != nil || menu.failed ? "Installed voice" : "Voice unavailable"
    NavigationLink {
      InstalledVoiceList(
        title: "Device voice", menu: menu, selected: selected, preview: preview,
        guidance: "Tap the speaker to listen. Tap a name to use that voice.",
        sample: { preview.play(selected: $0, rate: player.rate) },
        choose: {
          selected = $0
          player.chooseDeviceVoice($0)
        })
    } label: {
      LabeledContent("Device voice", value: current?.name ?? missing)
    }
    .accessibilityIdentifier("listen.deviceVoice")
    .onChange(of: player.rate) { preview.stop() }
    .onChange(of: player.playing) { if player.playing { preview.stop() } }
    .onChange(of: phase, initial: true) { _, phase in
      guard phase == .active else {
        preview.stop()
        return
      }
      if !DeviceVoiceMenu.included.contains(where: { $0.id == selected }) { menu.refresh() }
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
