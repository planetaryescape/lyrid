import AVFoundation
import Observation

@MainActor protocol VoiceClip: AnyObject {
  var ended: (() -> Void)? { get set }
  func play() throws
  func stop()
}

@MainActor final class SpokenClip: NSObject, VoiceClip, AVAudioPlayerDelegate {
  var ended: (() -> Void)?
  private let audio: AVAudioPlayer

  init(_ data: Data) throws {
    audio = try AVAudioPlayer(data: data)
    super.init()
    audio.delegate = self
  }

  func play() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .spokenAudio)
    try session.setActive(true)
    guard audio.play() else { throw ReaderError.service }
  }

  func stop() {
    audio.stop()
    if Narrator.shared.story == nil {
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in ended?() }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    Task { @MainActor in ended?() }
  }
}

@MainActor @Observable final class VoiceSamples {
  struct Source: Hashable {
    let article: String
    let text: String
    let kind: String

    @MainActor static func from(_ player: Narrator, _ stories: [Story], owner: String?) -> Source? {
      func opened(_ story: Story) -> Date {
        story.readingTimes?.values.map(\.end).max() ?? .distantPast
      }
      func usable(_ story: Story) -> Bool {
        owner != nil && story.accountID == owner && story.sync?.article != nil
      }
      let heard = player.story.flatMap { usable($0) ? $0 : nil }
      guard
        let story = heard ?? stories.filter(usable).max(by: { opened($0) < opened($1) }),
        let article = story.sync?.article
      else { return nil }
      let place = min(
        max(0, heard == nil ? story.position : player.index), max(0, story.paragraphs.count - 1))
      let segment = SpeechSegment.split(story.paragraphs, looks: story.looks).first {
        $0.paragraph == place && $0.kind != "image"
      }
      return Source(
        article: article, text: segment?.opening ?? "This is how this voice will read to you.",
        kind: segment?.kind ?? "prose")
    }
  }

  private(set) static var turn: Task<Void, Never>?
  private(set) var voice: String?
  private(set) var speaking = false
  private(set) var failure: (voice: String, text: String)?
  @ObservationIgnored var open: (Data) throws -> any VoiceClip = { try SpokenClip($0) }
  @ObservationIgnored private var clip: (any VoiceClip)?
  @ObservationIgnored private var ticket = 0
  @ObservationIgnored private var pausedListen = false
  @ObservationIgnored private var prepared = [[String]: String]()

  func toggle(_ id: String, _ source: Source, _ account: AccountReader, _ player: Narrator) {
    let playing = voice == id
    silence()
    guard !playing else { return }
    failure = nil
    if player.playing {
      player.pause()
      pausedListen = true
    }
    voice = id
    let mine = ticket
    let last = Self.turn
    Self.turn = Task {
      await last?.value
      await send(id, source, account, mine)
    }
  }

  func silence() {
    ticket += 1
    voice = nil
    speaking = false
    clip?.stop()
    clip = nil
  }

  func listenStarted() {
    pausedListen = false
    silence()
  }

  func leave(_ player: Narrator) {
    silence()
    if pausedListen, player.story != nil, !player.playing { player.resume() }
    pausedListen = false
  }

  private func send(_ id: String, _ source: Source, _ account: AccountReader, _ mine: Int) async {
    guard ticket == mine else { return }
    let owner = account.owner
    do {
      guard let owner else { throw ReaderError.login }
      let key = [owner, source.article, source.kind, source.text]
      if prepared[key] == nil {
        let made: AccountSpeech.Prepared = try await account.invoke(
          "action", "narration:prepare",
          ["articleId": source.article, "text": source.text, "kind": source.kind])
        prepared[key] = made.text
      }
      guard ticket == mine else { return }
      guard account.owner == owner, let text = prepared[key] else { throw ReaderError.login }
      let bytes: Data = try await account.invoke(
        "action", "speech:clip", ["articleId": source.article, "text": text, "voice": id])
      guard ticket == mine else { return }
      guard account.owner == owner else { throw ReaderError.login }
      let sound = try open(bytes)
      sound.ended = { [weak self] in if self?.ticket == mine { self?.silence() } }
      clip = sound
      try sound.play()
      speaking = true
    } catch {
      guard ticket == mine else { return }
      silence()
      failure = (
        id,
        (error as? Refusal)?.reason
          ?? "The sample couldn’t play. Check your connection and try again."
      )
    }
  }
}
