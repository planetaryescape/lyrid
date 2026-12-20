import AVFoundation

actor ReadingAudioSession {
  static let shared = ReadingAudioSession()
  #if DEBUG
    static let muted = ProcessInfo.processInfo.environment["MARGINALIA_MUTED_PLAYBACK"] == "1"
  #endif
  private var owner: UUID?

  func activate(_ id: UUID) throws {
    try Task.checkCancellation()
    let session = AVAudioSession.sharedInstance()
    if session.category != .playback || session.mode != .spokenAudio || !session.categoryOptions.isEmpty {
      try session.setCategory(.playback, mode: .spokenAudio)
    }
    try Task.checkCancellation()
    try session.setActive(true)
    owner = id
  }

  func prepare(_ data: Data, rate: Float, for id: UUID) throws -> sending AVAudioPlayer {
    try Task.checkCancellation()
    guard owner == id else { throw CancellationError() }
    let clip = try AVAudioPlayer(data: data)
    #if DEBUG
      if Self.muted { clip.volume = 0 }
    #endif
    clip.enableRate = true
    clip.rate = rate
    guard clip.prepareToPlay() else { throw OutputUnavailable() }
    try Task.checkCancellation()
    return clip
  }

  struct OutputUnavailable: Error {}

  @MainActor static func startClip(
    _ data: Data, rate: Float, for id: UUID, start: (AVAudioPlayer) -> Bool
  ) async throws -> AVAudioPlayer {
    for delay in [0, 200, 600] {
      if delay != 0 { try await Task.sleep(for: .milliseconds(delay)) }
      do {
        let clip = try await shared.prepare(data, rate: rate, for: id)
        try Task.checkCancellation()
        if start(clip) { return clip }
        clip.delegate = nil
        clip.stop()
      } catch is OutputUnavailable {
        try Task.checkCancellation()
      }
    }
    throw OutputUnavailable()
  }

  func release(_ id: UUID) throws {
    guard owner == id else { return }
    owner = nil
    try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
