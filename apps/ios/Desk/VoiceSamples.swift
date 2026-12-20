import AVFoundation
import Observation

@MainActor protocol VoiceClip: AnyObject {
  var ended: ((Bool) -> Void)? { get set }
  func play() async throws
  func stop()
}

@MainActor final class SpokenClip: NSObject, VoiceClip, AVAudioPlayerDelegate {
  var ended: ((Bool) -> Void)?
  private let bytes: Data
  private let rate: Float
  private var audio: AVAudioPlayer?
  private let sessionID = UUID()
  private var activation: Task<Void, Error>?

  init(_ bytes: Data, rate: Float = 1) {
    self.bytes = bytes
    self.rate = rate
  }

  func play() async throws {
    let start = Task {
      try await ReadingAudioSession.shared.activate(sessionID)
      let player = try await ReadingAudioSession.shared.prepare(bytes, rate: rate, for: sessionID)
      try Task.checkCancellation()
      player.delegate = self
      audio = player
      guard player.play() else { throw ReaderError.service }
    }
    activation = start
    defer { activation = nil }
    try await withTaskCancellationHandler {
      try await start.value
    } onCancel: {
      start.cancel()
    }
  }

  func stop() {
    activation?.cancel()
    activation = nil
    audio?.stop()
    audio = nil
    Task { [sessionID] in try? await ReadingAudioSession.shared.release(sessionID) }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in if audio === player { ended?(flag) } }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    audioPlayerDidFinishPlaying(player, successfully: false)
  }
}

@MainActor @Observable final class VoiceSamples {
  private(set) static var turn: Task<Void, Never>?
  private(set) var voice: String?
  private(set) var speaking = false
  private(set) var failure: (voice: String, text: String)?
  @ObservationIgnored var open: (Data) throws -> any VoiceClip = { SpokenClip($0) }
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
      sound.ended = { [weak self] finished in
        guard let self, self.ticket == mine else { return }
        self.silence()
        if !finished { self.failure = (id, "Playback stopped. Try another voice.") }
      }
      clip = sound
      try await sound.play()
      guard ticket == mine else { return }
      guard account.owner == owner else { throw ReaderError.login }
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
