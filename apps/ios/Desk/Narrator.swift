import AVFoundation
import MediaPlayer
import Observation

@MainActor @Observable
final class Narrator: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  static let shared = Narrator()
  static let speeds: [Float] = [0.8, 1, 1.2, 1.5, 1.75, 2]
  static let range: ClosedRange<Float> = 0.8...2
  static func snapped(_ rate: Float) -> Float {
    min(range.upperBound, max(range.lowerBound, (rate * 20).rounded() / 20))
  }
  static func name(_ rate: Float) -> String {
    rate.formatted(.number.precision(.fractionLength(0...2))) + "×"
  }
  private var accountSpeech: AccountSpeech?
  private var audio: AVAudioPlayer?
  private var fetching: Task<Void, Never>?
  var preparing = false
  var natural: Bool { accountSpeech != nil }
  var completed: UUID?
  var story: Story?
  var index = 0
  var playing = false
  var rate: Float = 1 {
    didSet {
      UserDefaults.standard.set(rate, forKey: "deviceNarrationRate")
      audio?.rate = rate
      if audio != nil { update() }
    }
  }
  var followRequest = 0
  private var began: Date?
  private var elapsed: TimeInterval = 0
  var failure: String?
  var progress: ((UUID, Int) -> Void)?
  private let synth = AVSpeechSynthesizer()
  private var current: AVSpeechUtterance?
  private var interrupted = false

  override init() {
    super.init()
    let stored = UserDefaults.standard.float(forKey: "deviceNarrationRate")
    if Self.range.contains(stored) { rate = stored }
    synth.delegate = self
    let commands = MPRemoteCommandCenter.shared()
    bind(commands.playCommand) { $0.resume() }
    bind(commands.pauseCommand) { $0.pause() }
    bind(commands.togglePlayPauseCommand) { $0.toggle() }
    bind(commands.nextTrackCommand) { $0.seek($0.index + 1) }
    bind(commands.previousTrackCommand) { $0.previous() }
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(interruption), name: AVAudioSession.interruptionNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(route), name: AVAudioSession.routeChangeNotification, object: nil)
  }

  private func bind(_ command: MPRemoteCommand, action: @escaping @MainActor (Narrator) -> Void) {
    command.addTarget { [weak self] _ in
      Task { @MainActor in if let self { action(self) } }
      return .success
    }
  }

  @objc private func route(_ event: Notification) {
    if event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    {
      pause()
    }
  }

  @objc private func interruption(_ event: Notification) {
    if event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      == AVAudioSession.InterruptionType.began.rawValue
    {
      interrupted = playing
      pause()
    } else {
      let options = event.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      if interrupted
        && AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume)
      {
        resume()
      }
      interrupted = false
    }
  }

  func start(_ item: Story, at start: Int, account: AccountReader? = nil) {
    clearAudio()
    completed = nil
    accountSpeech = account.flatMap { AccountSpeech(story: item, account: $0) }
    if account != nil && accountSpeech == nil {
      stop()
      failure = "Sign in to use the account voice for this article."
      return
    }
    story = item
    seek(start)
  }

  func previous() {
    let seconds = elapsed + (began.map { Date().timeIntervalSince($0) } ?? 0)
    seek(seconds > 3 ? index : max(0, index - 1))
  }

  func seek(_ next: Int) {
    guard let story else { return }
    clearAudio()
    current = nil
    synth.stopSpeaking(at: .immediate)
    elapsed = 0
    began = nil
    guard !story.paragraphs.isEmpty else {
      stop()
      return
    }
    index = min(max(0, next), story.paragraphs.count - 1)
    accountSpeech?.seek(index)
    progress?(story.id, index)
    resume()
  }

  func toggle() { playing ? pause() : resume() }

  func pause() {
    guard playing else { return }
    elapsed += began.map { Date().timeIntervalSince($0) } ?? 0
    began = nil
    audio?.pause()
    synth.pauseSpeaking(at: .immediate)
    playing = false
    update()
  }

  func resume() {
    failure = nil
    guard let story else { return }
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio)
      try session.setActive(true)
      if !playing { began = Date() }
      playing = true
      if let accountSpeech {
        if let audio {
          if !audio.isPlaying && !audio.play() { throw ReaderError.service }
        } else if fetching == nil {
          prepare(accountSpeech)
        }
      } else if !synth.continueSpeaking() && !synth.isSpeaking {
        speak(story)
      } else if current == nil {
        speak(story)
      }
      update()
    } catch {
      playing = false
      failure = error.localizedDescription
    }
  }

  private func speak(_ story: Story) {
    elapsed = 0
    began = Date()
    let line = AVSpeechUtterance(string: story.paragraphs[index])
    line.rate = AVSpeechUtteranceDefaultSpeechRate * rate
    current = line
    synth.speak(line)
  }

  private func clearAudio() {
    fetching?.cancel()
    fetching = nil
    preparing = false
    accountSpeech?.cancel()
    audio?.stop()
    audio = nil
  }

  private func prepare(_ source: AccountSpeech) {
    preparing = true
    began = nil
    fetching = Task { [weak self] in
      do {
        let bytes = try await source.load()
        guard let self, !Task.isCancelled, self.accountSpeech === source else { return }
        let clip = try AVAudioPlayer(data: bytes)
        clip.delegate = self
        clip.enableRate = true
        clip.rate = self.rate
        guard clip.prepareToPlay() else { throw ReaderError.service }
        self.audio = clip
        self.fetching = nil
        self.preparing = false
        if self.playing {
          guard clip.play() else { throw ReaderError.service }
          self.began = Date()
        }
        self.update()
      } catch {
        guard let self, !Task.isCancelled, self.accountSpeech === source else { return }
        self.retryableFailure()
      }
    }
  }

  private func retryableFailure() {
    clearAudio()
    playing = false
    failure =
      "The account voice stopped. Check your connection and account providers, then tap Play to retry. You can also choose Device voice."
    update()
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in
      guard self.audio === player, let source = accountSpeech, let story else { return }
      guard flag else {
        retryableFailure()
        return
      }
      audio = nil
      source.cursor += 1
      if source.cursor >= source.segments.count {
        finish(story)
        return
      }
      let next = source.segments[source.cursor].paragraph
      if index != next {
        index = next
        elapsed = 0
        progress?(story.id, index)
      } else {
        elapsed += began.map { Date().timeIntervalSince($0) } ?? 0
      }
      if playing { prepare(source) }
      update()
    }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    Task { @MainActor in if self.audio === player { retryableFailure() } }
  }

  private func finish(_ item: Story) {
    progress?(item.id, 0)
    completed = item.id
    stop()
  }

  func stop() {
    failure = nil
    clearAudio()
    accountSpeech = nil
    current = nil
    synth.stopSpeaking(at: .immediate)
    story = nil
    interrupted = false
    playing = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    } catch { failure = error.localizedDescription }
  }

  private func update() {
    guard let story else { return }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: story.title,
      MPMediaItemPropertyArtist: story.source
        + " · Paragraph \(index + 1) of \(story.paragraphs.count)",
      MPNowPlayingInfoPropertyPlaybackRate: playing ? rate : 0,
    ]
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in
      guard current === utterance, let story else { return }
      current = nil
      if index + 1 < story.paragraphs.count {
        index += 1
        progress?(story.id, index)
        if playing { speak(story) }
        update()
      } else {
        finish(story)
      }
    }
  }
}
