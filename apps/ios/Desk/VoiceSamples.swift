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
  private(set) static var turn: Task<Void, Never>?
  private(set) var voice: String?
  private(set) var speaking = false
  private(set) var failure: (voice: String, text: String)?
  @ObservationIgnored var open: (Data) throws -> any VoiceClip = { try SpokenClip($0) }
  @ObservationIgnored private var clip: (any VoiceClip)?
  @ObservationIgnored private var ticket = 0
  @ObservationIgnored private var pausedListen: UUID?

  func toggle(_ id: String, _ account: AccountReader, _ player: Narrator) {
    let playing = voice == id
    silence()
    guard !playing else { return }
    failure = nil
    if player.playing {
      player.pause()
      pausedListen = player.playbackID
    }
    voice = id
    let mine = ticket
    let owner = account.owner
    let last = Self.turn
    Self.turn = Task {
      await last?.value
      guard account.owner == owner else { return }
      await send(id, account, mine)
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
    pausedListen = nil
    silence()
  }

  func leave(_ player: Narrator) {
    silence()
    if pausedListen == player.playbackID, player.story != nil, !player.playing { player.resume() }
    pausedListen = nil
  }

  private func send(_ id: String, _ account: AccountReader, _ mine: Int) async {
    guard ticket == mine else { return }
    let owner = account.owner
    do {
      guard let owner else { throw ReaderError.login }
      let bytes: Data = try await account.invoke("action", "speech:sample", ["voice": id])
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
