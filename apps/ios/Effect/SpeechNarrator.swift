import AVFoundation
import MediaPlayer
import NaturalLanguage

@MainActor
final class SpeechNarrator: NSObject, NarrationQueueTransportDriver, AVSpeechSynthesizerDelegate {
  static let shared = SpeechNarrator()

  private static let rateKey = "effectNarrationRate"
  private static let voiceKey = "effectNarrationVoice"

  private lazy var queue = NarrationQueue(driver: self)
  private var synthesizer = AVSpeechSynthesizer()
  private var utterance: AVSpeechUtterance?
  private var completion: (@MainActor () -> Void)?
  private var presented = false
  private var needsRestart = false
  private var interruption: NarrationQueue.InterruptionID?

  private var articleID = ""
  private var title = ""
  private var source = ""
  private var paragraphs: [String] = []
  private var language = AVSpeechSynthesisVoice.currentLanguageCode()
  private var index = 0
  private var rate: Float = 1
  private var voiceID = ""
  private var problem = ""

  private var revision = 0
  private var watcher: (([String: Any]) -> Void)?

  private var activeRun: NarrationQueue.Checkpoint? {
    guard let checkpoint = queue.checkpoint else { return nil }
    switch checkpoint.phase {
    case .running, .paused, .interrupted: return checkpoint
    case .completed, .cancelled: return nil
    }
  }

  private var playing: Bool { activeRun?.phase == .running }

  override private init() {
    super.init()
    let stored = UserDefaults.standard.float(forKey: Self.rateKey)
    if (0.5...2).contains(stored) { rate = stored }
    voiceID = UserDefaults.standard.string(forKey: Self.voiceKey) ?? ""
    synthesizer.delegate = self
    bindRemoteCommands()
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification,
      object: nil)
  }

  var snapshot: [String: Any] {
    [
      "revision": revision, "articleId": articleID, "index": index, "playing": playing,
      "rate": Double(rate), "voice": voiceID, "problem": problem,
    ]
  }

  func watch(after known: Int, reply: @escaping ([String: Any]) -> Void) {
    watcher?(snapshot)
    watcher = nil
    if known == revision {
      watcher = reply
    } else {
      reply(snapshot)
    }
  }

  func load(id: String, title: String, source: String, paragraphs: [String]) {
    if id == articleID && paragraphs == self.paragraphs {
      self.title = title
      self.source = source
      return publish()
    }
    stop()
    articleID = id
    self.title = title
    self.source = source
    self.paragraphs = paragraphs
    language = Self.language(of: paragraphs)
    index = 0
    publish()
  }

  func clear() {
    stop()
    articleID = ""
    title = ""
    source = ""
    paragraphs = []
    index = 0
    publish()
  }

  func play() {
    guard !paragraphs.isEmpty, activateSession() else { return publish() }
    problem = ""
    if let run = activeRun {
      if let interruption {
        queue.endInterruption(interruption, shouldResume: true)
        self.interruption = nil
      }
      queue.resume(for: run.runID)
    } else {
      queue.replace(paragraphIndices: Array(index..<paragraphs.count))
    }
    publish()
  }

  func pausePlayback() {
    if let run = activeRun { queue.pause(for: run.runID) }
    publish()
  }

  func seek(to next: Int, startPlaying: Bool) {
    guard !paragraphs.isEmpty else { return }
    let resume = startPlaying || playing
    interruption = nil
    queue.cancel()
    index = min(max(0, next), paragraphs.count - 1)
    if resume { play() } else { publish() }
  }

  func setRate(_ next: Float) {
    rate = min(2, max(0.5, next))
    UserDefaults.standard.set(rate, forKey: Self.rateKey)
    restartParagraph()
  }

  func setVoice(_ id: String) {
    voiceID = id
    UserDefaults.standard.set(id, forKey: Self.voiceKey)
    restartParagraph()
  }

  private func restartParagraph() {
    if activeRun == nil { publish() } else { seek(to: index, startPlaying: false) }
  }

  private func stop() {
    interruption = nil
    queue.cancel()
    problem = ""
    presented = false
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    releaseSession()
  }

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    index = paragraphIndex
    self.completion = completion
    speak()
    publish()
  }

  func cancel() {
    completion = nil
    resetSynthesizer()
  }

  func pause() -> NarrationQueue.TransportState {
    if !synthesizer.pauseSpeaking(at: .immediate) {
      needsRestart = true
      resetSynthesizer()
    }
    return .paused
  }

  func resume() -> NarrationQueue.TransportState {
    if needsRestart || !synthesizer.isPaused || !synthesizer.continueSpeaking() {
      resetSynthesizer()
      speak()
    }
    return .running
  }

  private func speak() {
    needsRestart = false
    guard paragraphs.indices.contains(index) else { return }
    let line = AVSpeechUtterance(string: paragraphs[index])
    line.voice = voice()
    line.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * rate)
    line.postUtteranceDelay = 0.22 / Double(rate)
    utterance = line
    presented = true
    synthesizer.speak(line)
  }

  private func resetSynthesizer() {
    utterance = nil
    synthesizer.delegate = nil
    synthesizer.stopSpeaking(at: .immediate)
    synthesizer = AVSpeechSynthesizer()
    synthesizer.delegate = self
  }

  private func finished(_ line: ObjectIdentifier) {
    guard let utterance, ObjectIdentifier(utterance) == line, let completion else { return }
    self.utterance = nil
    self.completion = nil
    completion()
    if queue.checkpoint?.phase == .completed {
      index = 0
      releaseSession()
    }
    publish()
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    let line = ObjectIdentifier(utterance)
    Task { @MainActor in finished(line) }
  }

  private func activateSession() -> Bool {
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .spokenAudio)
      try session.setActive(true)
      return true
    } catch {
      problem = "The voice could not start. Another app may be using the sound."
      return false
    }
  }

  private func releaseSession() {
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func publish() {
    revision += 1
    updateNowPlaying()
    let reply = watcher
    watcher = nil
    reply?(snapshot)
  }

  private func updateNowPlaying() {
    guard !paragraphs.isEmpty, presented else { return }
    let detail = "Paragraph \(index + 1) of \(paragraphs.count)"
    MPNowPlayingInfoCenter.default().nowPlayingInfo = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyArtist: source.isEmpty ? detail : "\(source) · \(detail)",
      MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(rate) : 0,
    ]
  }

  private func bindRemoteCommands() {
    let commands = MPRemoteCommandCenter.shared()
    bind(commands.playCommand) { $0.play() }
    bind(commands.pauseCommand) { $0.pausePlayback() }
    bind(commands.togglePlayPauseCommand) { narrator in
      if narrator.playing { narrator.pausePlayback() } else { narrator.play() }
    }
    bind(commands.nextTrackCommand) { $0.seek(to: $0.index + 1, startPlaying: false) }
    bind(commands.previousTrackCommand) { $0.seek(to: $0.index - 1, startPlaying: false) }
  }

  private func bind(
    _ command: MPRemoteCommand, action: @escaping @MainActor (SpeechNarrator) -> Void
  ) {
    command.addTarget { [weak self] _ in
      Task { @MainActor in if let self { action(self) } }
      return .success
    }
  }

  @objc nonisolated private func routeChanged(_ event: Notification) {
    guard
      event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    else { return }
    Task { @MainActor in
      if let run = activeRun { queue.routeLost(for: run.runID) }
      publish()
    }
  }

  @objc nonisolated private func interrupted(_ event: Notification) {
    guard let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    let options = AVAudioSession.InterruptionOptions(
      rawValue: event.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
    Task { @MainActor in
      if type == .began {
        guard let run = activeRun else { return }
        interruption = queue.beginInterruption(for: run.runID)
        needsRestart = true
      } else if let interruption {
        let resume = options.contains(.shouldResume) && activateSession()
        queue.endInterruption(interruption, shouldResume: resume)
        self.interruption = nil
      }
      publish()
    }
  }

  private static func language(of paragraphs: [String]) -> String {
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(String(paragraphs.prefix(5).joined(separator: " ").prefix(1500)))
    let preferred = AVSpeechSynthesisVoice.currentLanguageCode()
    guard let code = recognizer.dominantLanguage?.rawValue else { return preferred }
    if preferred.hasPrefix(code) { return preferred }
    return Locale.preferredLanguages.first { $0.hasPrefix(code) } ?? code
  }

  private static var installed: [AVSpeechSynthesisVoice] {
    AVSpeechSynthesisVoice.speechVoices().filter { $0.voiceTraits.isEmpty }
  }

  private static func base(_ language: String) -> String {
    String(language.prefix { $0 != "-" })
  }

  private func voice() -> AVSpeechSynthesisVoice? {
    if !voiceID.isEmpty, let chosen = AVSpeechSynthesisVoice(identifier: voiceID) {
      return chosen
    }
    let fallback = AVSpeechSynthesisVoice(language: language)
    func score(_ voice: AVSpeechSynthesisVoice) -> (Int, Int, Int) {
      (
        voice.quality.rawValue, voice.language == language ? 1 : 0,
        voice.identifier == fallback?.identifier ? 1 : 0
      )
    }
    return Self.installed.filter { Self.base($0.language) == Self.base(language) }
      .max { score($0) < score($1) } ?? fallback
  }

  func voices() -> [[String: String]] {
    let wanted = Set(([language] + Locale.preferredLanguages).map(Self.base))
    return Self.installed.filter { wanted.contains(Self.base($0.language)) }
      .sorted {
        (-$0.quality.rawValue, $0.language, $0.name)
          < (-$1.quality.rawValue, $1.language, $1.name)
      }
      .map { voice in
        let locale = Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language
        let tier =
          voice.quality == .premium ? ", Premium" : voice.quality == .enhanced ? ", Enhanced" : ""
        return ["id": voice.identifier, "name": voice.name, "detail": locale + tier]
      }
  }
}
