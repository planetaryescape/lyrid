import AVFoundation
import MediaPlayer
import Observation

@MainActor @Observable final class Narrator: NSObject, AVSpeechSynthesizerDelegate {
  var story: Story?
  var index = 0
  var playing = false
  var rate: Float = 1 {
    didSet { UserDefaults.standard.set(rate, forKey: "deviceNarrationRate") }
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
    if (0.8...2).contains(stored) { rate = stored }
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

  func start(_ item: Story, at start: Int) {
    story = item
    seek(start)
  }

  func previous() {
    let seconds = elapsed + (began.map { Date().timeIntervalSince($0) } ?? 0)
    seek(seconds > 3 ? index : max(0, index - 1))
  }

  func seek(_ next: Int) {
    guard let story else { return }
    current = nil
    synth.stopSpeaking(at: .immediate)
    elapsed = 0
    began = nil
    guard !story.paragraphs.isEmpty else {
      stop()
      return
    }
    index = min(max(0, next), story.paragraphs.count - 1)
    progress?(story.id, index)
    resume()
  }

  func toggle() { playing ? pause() : resume() }

  func pause() {
    guard playing else { return }
    elapsed += began.map { Date().timeIntervalSince($0) } ?? 0
    began = nil
    synth.pauseSpeaking(at: .immediate)
    playing = false
    update()
  }

  func resume() {
    guard let story else { return }
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio)
      try session.setActive(true)
      if !playing { began = Date() }
      playing = true
      if !synth.continueSpeaking() && !synth.isSpeaking {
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

  func stop() {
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
        progress?(story.id, 0)
        stop()
      }
    }
  }
}
