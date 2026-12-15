import Foundation
import PhononTTS

@MainActor protocol RecordedSpeech: AnyObject {
  var segments: [SpeechSegment] { get }
  var cursor: Int { get set }
  var voiceName: String? { get }
  func seek(_ paragraph: Int)
  func cancel()
  func load() async throws -> Data
}

extension RecordedSpeech {
  func rest(of paragraph: Int) -> String {
    segments.dropFirst(cursor).prefix { $0.paragraph == paragraph }.map(\.text)
      .joined(separator: " ")
  }
}

enum EnglishVoice: String, CaseIterable, Sendable {
  case maeve = "Maeve"
  case hugh = "Hugh"
  case zoey = "Zoey"
  case miles = "Miles"

  var accent: String {
    switch self {
    case .maeve, .hugh: "British English"
    case .zoey, .miles: "American English"
    }
  }

  static func selected(_ choice: String, for excerpt: String) -> Self? {
    if !choice.isEmpty { return Self(rawValue: choice) }
    let language = DeviceVoices.language(
      for: excerpt, preferred: Locale.preferredLanguages.first ?? "en")
    return language.split(separator: "-").first == "en" ? .maeve : nil
  }
}

actor EnglishSpeech {
  static let shared = EnglishSpeech()
  private var engine: Phonon?
  private var turn: Task<Void, Never>?
  private var release: Task<Void, Never>?

  func render(_ text: String, with voice: EnglishVoice) async throws -> Data {
    try Task.checkCancellation()
    let previous = turn
    let task = Task {
      await previous?.value
      try Task.checkCancellation()
      return try await synthesize(text, voice)
    }
    turn = Task { _ = await task.result }
    return try await withTaskCancellationHandler {
      try await task.value
    } onCancel: {
      task.cancel()
    }
  }

  private func clear() { engine = nil }

  private func synthesize(_ text: String, _ voice: EnglishVoice) async throws -> Data {
    release?.cancel()
    defer {
      release = Task { [weak self] in
        guard (try? await Task.sleep(for: .seconds(90))) != nil else { return }
        await self?.clear()
      }
    }
    if engine == nil {
      guard let source = Bundle.main.url(forResource: "phonon-31m-en", withExtension: nil)
      else { throw CocoaError(.fileNoSuchFile) }
      let folder = try PhononModels.install(bundled: source)
      engine = try await Phonon.load(models: folder, language: .english, computeUnit: .cpu)
    }
    try Task.checkCancellation()
    guard let engine else { throw ReaderError.service }
    if engine.voice != voice.rawValue { try await engine.setVoice(voice.rawValue) }
    try Task.checkCancellation()
    let samples = try await engine.synthesize(text)
    try Task.checkCancellation()
    return try Self.wave(samples)
  }

  static func wave(_ samples: [Float]) throws -> Data {
    guard !samples.isEmpty, samples.count <= (Int(UInt32.max) - 36) / 2 else {
      throw ReaderError.empty
    }
    let bytes = UInt32(samples.count * 2)
    let frequency = UInt32(Phonon.sampleRate)
    var data = Data(capacity: 44 + Int(bytes))
    func number<T: FixedWidthInteger>(_ value: T) {
      withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    data.append(contentsOf: "RIFF".utf8)
    number(bytes + 36)
    data.append(contentsOf: "WAVEfmt ".utf8)
    number(UInt32(16))
    number(UInt16(1))
    number(UInt16(1))
    number(frequency)
    number(frequency * 2)
    number(UInt16(2))
    number(UInt16(16))
    data.append(contentsOf: "data".utf8)
    number(bytes)
    let pcm = samples.map { value in
      Int16(value.isFinite ? max(-1, min(1, value)) * 32767 : 0).littleEndian
    }
    pcm.withUnsafeBytes { data.append(contentsOf: $0) }
    return data
  }
}

@MainActor final class LocalSpeech: RecordedSpeech {
  let segments: [SpeechSegment]
  let voice: EnglishVoice
  var voiceName: String? { voice.rawValue }
  var cursor = 0
  private var queued: (index: Int, task: Task<Data, Error>)?
  private let render: (String, EnglishVoice) async throws -> Data

  init?(
    story: Story, selected: String, resuming previous: (any RecordedSpeech)? = nil,
    render: @escaping (String, EnglishVoice) async throws -> Data = {
      try await EnglishSpeech.shared.render($0, with: $1)
    }
  ) {
    let sample = String(story.paragraphs.prefix(5).map { $0.prefix(400) }.joined(separator: " "))
    guard let voice = EnglishVoice.selected(selected, for: sample) else { return nil }
    self.voice = voice
    self.render = render
    if let previous {
      var parts: [SpeechSegment] = []
      for (index, segment) in previous.segments.enumerated() {
        if index == previous.cursor { cursor = parts.count }
        let shorter = SpeechSegment.split([segment.text], limit: 420)
        parts += shorter.map { part in
          let range = segment.range.flatMap { parent in
            part.range.map { NSRange(location: parent.location + $0.location, length: $0.length) }
          }
          return SpeechSegment(
            paragraph: segment.paragraph, text: part.text, kind: segment.kind, range: range)
        }
      }
      segments = parts
    } else {
      segments = SpeechSegment.split(story.paragraphs, looks: story.looks, limit: 420)
    }
    if segments.isEmpty { return nil }
  }

  func seek(_ paragraph: Int) {
    cancel()
    cursor = segments.firstIndex { $0.paragraph >= paragraph } ?? max(0, segments.count - 1)
  }

  func cancel() {
    queued?.task.cancel()
    queued = nil
  }

  private func request(_ index: Int) -> Task<Data, Error> {
    let segment = segments[index]
    let text = segment.kind == "code" ? "A code sample appears here." : segment.text
    let task = Task { [render, voice] in try await render(text, voice) }
    queued = (index, task)
    return task
  }

  func load() async throws -> Data {
    let position = cursor
    guard segments.indices.contains(position) else { throw ReaderError.empty }
    let task = queued.flatMap { $0.index == position ? $0.task : nil } ?? request(position)
    let audio = try await task.value
    try Task.checkCancellation()
    guard cursor == position, queued?.task == task else { throw CancellationError() }
    queued = nil
    if segments.indices.contains(position + 1) { _ = request(position + 1) }
    return audio
  }
}
