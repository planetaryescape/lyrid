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
  private var recording: (any RecordedSpeech)?
  private var installedName: String?
  private var chosen = UserDefaults.standard.string(forKey: DeviceVoices.preference) ?? ""
  var fromAccount: Bool { recording is AccountSpeech }
  var voiceName: String {
    recording?.voiceName ?? installedName ?? (fromAccount ? "Account voice" : "Device voice")
  }
  private var audio: AVAudioPlayer?
  #if DEBUG
    @ObservationIgnored var prepared: ((AVAudioPlayer) -> Void)?
  #endif
  private var fetching: Task<Void, Never>?
  private var waiting: Task<Void, Never>?
  var preparing = false
  var natural: Bool { recording != nil }
  var completed: UUID?
  var story: Story?
  var index = 0
  private(set) var spokenRange: NSRange?
  private(set) var clipProgress = 0.0
  private var deviceOffset: Int?
  @ObservationIgnored private var sentences = [NSRange]()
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
  private(set) var playbackID = UUID()
  @ObservationIgnored private var cover: (title: String, art: MPMediaItemArtwork)?
  private var grace = UIBackgroundTaskIdentifier.invalid
  @ObservationIgnored var patience = Duration.seconds(12)
  @ObservationIgnored var findVoice = DeviceVoices.find
  @ObservationIgnored var away = { UIApplication.shared.applicationState == .background }
  @ObservationIgnored private var sessionID = UUID()
  @ObservationIgnored private var activation: Task<Void, Never>?
  @ObservationIgnored var activate: (UUID) async throws -> Void = {
    try await ReadingAudioSession.shared.activate($0)
  }
  @ObservationIgnored var release: (UUID) async throws -> Void = {
    try await ReadingAudioSession.shared.release($0)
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
    guard let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    if type == .began {
      let shouldResume = playing || interrupted
      pause()
      interrupted = shouldResume
    } else if type == .ended {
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
    playbackID = UUID()
    interrupted = false
    completed = nil
    chosen = UserDefaults.standard.string(forKey: DeviceVoices.preference) ?? ""
    installedName = nil
    recording =
      account.flatMap { AccountSpeech(story: item, account: $0) }
      ?? LocalSpeech(story: item, selected: chosen)
    story = item
    seek(start, startPlaying: true)
    if account != nil, !fromAccount, failure == nil {
      failure = "This is the device voice. Sign in to use your account voice."
    }
  }

  func chooseDeviceVoice(_ id: String) {
    chosen = id
    guard let story, !fromAccount else { return }
    interrupted = false
    let resumeAfterChange = playing
    playing = false
    clearAudio()
    current = nil
    synth.stopSpeaking(at: .immediate)
    installedName = nil
    recording = LocalSpeech(story: story, selected: id)
    recording?.seek(index)
    if resumeAfterChange { resume() }
  }

  func previous() {
    let seconds = elapsed + (began.map { Date().timeIntervalSince($0) } ?? 0)
    seek(seconds > 3 ? index : max(0, index - 1))
  }

  func seek(_ next: Int, startPlaying: Bool = false) {
    guard let story else { return }
    let play = startPlaying || playing
    playing = false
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
    recording?.seek(index)
    progress?(story.id, index)
    if play {
      resume()
    } else {
      interrupted = false
      update()
    }
  }

  func toggle() { playing ? pause() : resume() }

  func pause() {
    interrupted = false
    guard playing else { return }
    elapsed += began.map { Date().timeIntervalSince($0) } ?? 0
    began = nil
    audio?.pause()
    if let activation {
      activation.cancel()
      self.activation = nil
      releaseAudio()
    }
    arrived()
    recording?.cancel()
    synth.pauseSpeaking(at: .immediate)
    playing = false
    update()
  }

  func resume() {
    interrupted = false
    failure = nil
    guard let story, !playing else { return }
    playing = true
    preparing = true
    activation = Task { [weak self, activate, sessionID] in
      do {
        try await activate(sessionID)
        guard let self, !Task.isCancelled, self.playing else { return }
        self.activation = nil
        self.preparing = false
        try self.play(story)
      } catch {
        guard let self, !Task.isCancelled else { return }
        self.activation = nil
        self.preparing = false
        self.playing = false
        self.releaseAudio()
        self.failure =
          "The voice couldn’t start. Another app may be using the sound. Tap Play to try again."
        self.update()
      }
    }
  }

  private func play(_ story: Story) throws {
    began = Date()
    if let recording {
      if let audio {
        if !audio.isPlaying && !audio.play() { throw ReaderError.service }
        (recording as? AccountSpeech)?.resumeBuffer()
      } else if fetching == nil {
        prepare(recording)
      }
    } else if !synth.continueSpeaking() && !synth.isSpeaking {
      speak(story)
    } else if current == nil {
      speak(story)
    }
    update()
  }

  private func speak(_ story: Story, _ words: String = "") {
    arrived()
    elapsed = 0
    began = nil
    preparing = true
    let text = words.isEmpty ? story.paragraphs[index] : words
    let original = story.paragraphs[index]
    deviceOffset = original.hasSuffix(text) ? original.utf16.count - text.utf16.count : nil
    fetching = Task { [weak self, findVoice, chosen] in
      do {
        let voice = try await findVoice(text, chosen)
        guard let self, !Task.isCancelled, playing else { return }
        installedName = voice?.name
        let line = DeviceVoices.utterance(text, voice: voice, rate: rate)
        current = line
        began = Date()
        arrived()
        synth.speak(line)
        update()
      } catch {
        guard let self, !Task.isCancelled else { return }
        pause()
        releaseAudio()
        failure = "The device voice didn’t respond. Try another voice in Settings."
      }
    }
  }

  private func clearAudio() {
    activation?.cancel()
    activation = nil
    spokenRange = nil
    clipProgress = 0
    deviceOffset = nil
    sentences.removeAll()
    arrived()
    recording?.cancel()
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

  func followRecording() async {
    while !Task.isCancelled && playing && natural {
      if let audio, audio.duration.isFinite, audio.duration > 0, audio.currentTime.isFinite {
        let portion = min(1, max(0, audio.currentTime / audio.duration))
        if let first = sentences.first, let last = sentences.last {
          let offset = Double(first.location) + portion * Double(NSMaxRange(last) - first.location)
          let cue = sentences.first { offset < Double(NSMaxRange($0)) } ?? last
          if spokenRange != cue { spokenRange = cue }
          clipProgress = min(
            1, max(0, (offset - Double(cue.location)) / Double(max(1, cue.length))))
        }
      }
      do { try await Task.sleep(for: .milliseconds(550)) } catch { return }
    }
  }

  private func prepare(_ source: any RecordedSpeech) {
    clipProgress = 0
    sentences =
      source.segments.indices.contains(source.cursor)
      ? source.segments[source.cursor].sentences : []
    spokenRange = sentences.first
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
        if self.playing, self.fromAccount && self.away() { return self.fallBack(nil) }
      }
    }
    fetching = Task { [weak self] in
      do {
        let bytes = try await source.load()
        guard let self, !Task.isCancelled, self.recording === source else { return }
        let clip = try await ReadingAudioSession.startClip(
          bytes, rate: self.rate, for: self.sessionID
        ) { clip in
          clip.delegate = self
          if clip.rate != self.rate { clip.rate = self.rate }
          #if DEBUG
            self.prepared?(clip)
          #endif
          return !self.playing || clip.play()
        }
        guard !Task.isCancelled, self.recording === source else {
          clip.stop()
          return
        }
        self.audio = clip
        if self.playing { self.began = Date() }
        self.arrived()
        self.update()
      } catch {
        guard let self, !Task.isCancelled, self.recording === source else { return }
        if error is ReadingAudioSession.OutputUnavailable {
          self.pause()
          self.releaseAudio()
          self.failure = "Audio output stopped. Check your headphones or speaker, then tap Play."
          return
        }
        self.fallBack(error)
      }
    }
  }

  private func fallBack(_ error: Error?) {
    guard let story, let source = recording else { return }
    let rest = source.rest(of: index)
    clearAudio()
    recording = nil
    let reason =
      (error as? Refusal)?.reason
      ?? (source is AccountSpeech
        ? "Your account voice stopped. Check your connection."
        : "This voice couldn’t read the passage.")
    failure = reason + " The device voice reads from here."
    if source is AccountSpeech,
      let local = LocalSpeech(story: story, selected: chosen, resuming: source)
    {
      recording = local
      if playing { prepare(local) }
    } else if playing {
      speak(story, rest)
    }
    update()
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in
      guard self.audio === player, let source = recording, let story else { return }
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
    recording = nil
    playbackID = UUID()
    current = nil
    synth.stopSpeaking(at: .immediate)
    story = nil
    interrupted = false
    playing = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    releaseAudio()
  }

  private func releaseAudio() {
    let old = sessionID
    sessionID = UUID()
    Task { [weak self, release, sessionID] in
      do { try await release(old) } catch {
        guard let self, self.sessionID == sessionID, self.story == nil else { return }
        let busy = (error as NSError).code == AVAudioSession.ErrorCode.isBusy.rawValue
        if !busy { self.failure = error.plain }
      }
    }
  }

  private func update() {
    guard let story else { return }
    let cover =
      cover.flatMap { $0.title == story.title ? $0 : nil }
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
    _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange,
    utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in
      guard current === utterance, let deviceOffset else { return }
      spokenRange = NSRange(location: deviceOffset + range.location, length: range.length)
    }
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in
      guard current === utterance, let story else { return }
      current = nil
      spokenRange = nil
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
