import AVFoundation
import MediaPlayer
import Observation
import UIKit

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
  private var waiting: Task<Void, Never>?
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
  @ObservationIgnored private var cover: (title: String, art: MPMediaItemArtwork)?
  private var grace = UIBackgroundTaskIdentifier.invalid
  @ObservationIgnored var patience = Duration.seconds(12)
  @ObservationIgnored var away = { UIApplication.shared.applicationState == .background }
  @ObservationIgnored var release = {
    try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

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
    bind(commands.seekForwardCommand) { $0.seek($0.index + 1) }
    bind(commands.seekBackwardCommand) { $0.previous() }
    bind(commands.stopCommand) { $0.stop() }
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(interruption), name: AVAudioSession.interruptionNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(route), name: AVAudioSession.routeChangeNotification, object: nil)
  }

  private func bind(_ command: MPRemoteCommand, action: @escaping @MainActor (Narrator) -> Void) {
    command.addTarget { [weak self] event in
      if (event as? MPSeekCommandEvent)?.type == .endSeeking { return .success }
      Task { @MainActor in if let self { action(self) } }
      return .success
    }
  }

  @objc nonisolated private func route(_ event: Notification) {
    if event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    {
      Task { @MainActor in pause() }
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
    story = item
    seek(start)
    if account != nil, accountSpeech == nil, failure == nil {
      failure = "This is the device voice. Sign in to use your account voice."
    }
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
      failure =
        "The voice couldn’t start. Another app may be using the sound. Tap Play to try again."
    }
  }

  private func speak(_ story: Story, _ words: String = "") {
    elapsed = 0
    began = Date()
    let line = AVSpeechUtterance(string: words.isEmpty ? story.paragraphs[index] : words)
    line.rate = AVSpeechUtteranceDefaultSpeechRate * rate
    current = line
    synth.speak(line)
  }

  private func clearAudio() {
    arrived()
    accountSpeech?.cancel()
    audio?.stop()
    audio = nil
  }

  private func arrived() {
    fetching?.cancel()
    fetching = nil
    waiting?.cancel()
    waiting = nil
    preparing = false
    guard grace != .invalid else { return }
    UIApplication.shared.endBackgroundTask(grace)
    grace = .invalid
  }

  private func prepare(_ source: AccountSpeech) {
    arrived()
    preparing = true
    began = nil
    grace = UIApplication.shared.beginBackgroundTask { [weak self] in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.playing ? self.fallBack(nil) : self.arrived()
      }
    }
    waiting = Task { [weak self, patience] in
      while (try? await Task.sleep(for: patience)) != nil {
        guard let self, self.preparing else { return }
        if self.playing, self.away() { return self.fallBack(nil) }
      }
    }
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
        if self.playing {
          guard clip.play() else { throw ReaderError.service }
          self.began = Date()
        }
        self.arrived()
        self.update()
      } catch {
        guard let self, !Task.isCancelled, self.accountSpeech === source else { return }
        self.fallBack(error)
      }
    }
  }

  private func fallBack(_ error: Error?) {
    guard let story, let source = accountSpeech else { return }
    let rest = source.rest(of: index)
    clearAudio()
    accountSpeech = nil
    let reason =
      (error as? Refusal)?.reason ?? "Your account voice stopped. Check your connection."
    failure = reason + " The device voice reads from here."
    if playing { speak(story, rest) }
    update()
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in
      guard self.audio === player, let source = accountSpeech, let story else { return }
      guard flag else {
        fallBack(nil)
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
    Task { @MainActor in if self.audio === player { fallBack(error) } }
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
    do { try release() } catch {
      let busy = (error as NSError).code == AVAudioSession.ErrorCode.isBusy.rawValue
      if !busy { failure = error.plain }
    }
  }

  private func update() {
    guard let story else { return }
    let cover = cover.flatMap { $0.title == story.title ? $0 : nil }
      ?? (title: story.title, art: Self.cover(story.title))
    self.cover = cover
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: story.title,
      MPMediaItemPropertyArtwork: cover.art,
      MPMediaItemPropertyArtist: story.source
        + " · Paragraph \(index + 1) of \(story.paragraphs.count)",
      MPNowPlayingInfoPropertyPlaybackRate: playing ? rate : 0,
    ]
  }

  private static func cover(_ title: String) -> MPMediaItemArtwork {
    let size = CGSize(width: 600, height: 600)
    let image = UIGraphicsImageRenderer(size: size).image { context in
      UIColor(DeskColor.page).setFill()
      context.fill(CGRect(origin: .zero, size: size))
      let style = NSMutableParagraphStyle()
      style.lineBreakMode = .byTruncatingTail
      let plain = UIFont.systemFont(ofSize: 64, weight: .regular)
      let serif = plain.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: 64) }
      (title as NSString).draw(
        with: CGRect(x: 48, y: 48, width: 504, height: 504),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
        attributes: [
          .font: serif ?? plain, .foregroundColor: UIColor(DeskColor.ink), .paragraphStyle: style,
        ], context: nil)
    }
    return artwork(image, size)
  }

  nonisolated private static func artwork(_ image: UIImage, _ size: CGSize) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: size) { _ in image }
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
