import AVFoundation
import Foundation
import MediaPlayer
import NaturalLanguage
import UIKit

@MainActor
final class SpeechNarrator: NSObject, NarrationQueueTransportDriver, AVSpeechSynthesizerDelegate,
  AVAudioPlayerDelegate
{
  static let shared = SpeechNarrator()

  private static let rateKey = "effectNarrationRate"
  private static let voiceKey = "effectNarrationVoice"
  private static let accountVoiceID = "account"
  private static let ahead = 4

  private struct AccountSetup {
    let owner: String
    let convexUrl: String
    let token: String
    let voiceId: String

    init?(_ value: [String: Any]?) {
      guard let value,
        let owner = value["owner"] as? String, !owner.isEmpty,
        let convexUrl = value["convexUrl"] as? String, Self.actionURL(convexUrl) != nil,
        let token = value["token"] as? String, !token.isEmpty,
        let voiceId = value["voiceId"] as? String, !voiceId.isEmpty
      else { return nil }
      self.owner = owner
      self.convexUrl = convexUrl
      self.token = token
      self.voiceId = voiceId
    }

    static func actionURL(_ convexUrl: String) -> URL? {
      guard let parts = URLComponents(string: convexUrl),
        let scheme = parts.scheme, let host = parts.host, !host.isEmpty,
        parts.port != 0, parts.user == nil, parts.password == nil,
        parts.query == nil, parts.fragment == nil,
        parts.path.isEmpty || parts.path == "/",
        scheme == "https"
          || (scheme == "http"
            && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)),
        let origin = parts.url
      else { return nil }
      var base = origin.absoluteString
      if base.hasSuffix("/") { base.removeLast() }
      return URL(string: base + "/api/action")
    }
  }

  private enum AccountFailure: Error {
    case changed
    case unavailable
    case refused(String)
    case network
    case decode
    case output
  }

  private lazy var queue = NarrationQueue(driver: self)
  private var synthesizer = AVSpeechSynthesizer()
  private var utterance: AVSpeechUtterance?
  private var completion: (@MainActor () -> Void)?
  private var presented = false
  private var needsRestart = false
  private var interruption: NarrationQueue.InterruptionID?
  private var deviceOffset: Int?

  private var articleID = ""
  private var title = ""
  private var source = ""
  private var paragraphs: [String] = []
  private var segments: [NarrationSegment] = []
  private var language = AVSpeechSynthesisVoice.currentLanguageCode()
  private var index = 0
  private var rate: Float = 1
  private var voiceID = ""
  private var problem = ""

  private var accountSetup: AccountSetup?
  private var accountSelected = false
  private var accountFailed = false
  private var accountPreparing = false
  private var accountPaused = false
  private var segmentCursor = 0
  private var accountAudio: [Int: Data] = [:]
  private var accountRequests: [Int: Task<Data, Error>] = [:]
  private var accountLoad: Task<Void, Never>?
  private var accountPrefetch: Task<Void, Never>?
  private var accountWaiting: Task<Void, Never>?
  private var followTask: Task<Void, Never>?
  private var accountPlayer: AVAudioPlayer?
  private var accountToken = UUID()
  private var pendingDeviceText: String?
  private var spokenLocation: Int?
  private var spokenLength: Int?
  private var sentenceProgress = 0.0
  private var grace = UIBackgroundTaskIdentifier.invalid
  var patience = Duration.seconds(12)
  var away = { UIApplication.shared.applicationState == .background }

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
  private var accountActive: Bool { accountSelected && accountSetup != nil && !accountFailed }
  private var snapshotVoice: String { accountActive ? Self.accountVoiceID : voiceID }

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
      "rate": Double(rate), "voice": snapshotVoice, "problem": problem,
      "preparing": accountPreparing, "fromAccount": accountActive,
      "spokenLocation": spokenLocation.map { $0 as Any } ?? NSNull(),
      "spokenLength": spokenLength.map { $0 as Any } ?? NSNull(),
      "progress": sentenceProgress,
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

  func load(
    id: String, title: String, source: String, paragraphs: [String],
    account: [String: Any]? = nil
  ) {
    let setup = AccountSetup(account)
    if id == articleID && paragraphs == self.paragraphs {
      self.title = title
      self.source = source
      let previous = accountSetup
      accountSetup = setup
      let changedOwner = previous?.owner != setup?.owner
      let changedVoice = changedOwner || previous?.voiceId != setup?.voiceId
        || previous?.convexUrl != setup?.convexUrl
      if setup == nil || changedOwner {
        accountSelected = false
        accountFailed = false
      } else if setup != nil && accountSelected && !playing {
        accountFailed = false
      }
      if changedVoice || setup == nil { accountAudio.removeAll() }
      if (changedOwner || setup == nil) && playing {
        stop()
        self.title = title
        self.source = source
        accountSetup = setup
        accountSelected = false
        accountFailed = false
        return publish()
      }
      return publish()
    }
    stop()
    articleID = id
    self.title = title
    self.source = source
    self.paragraphs = paragraphs
    segments = NarrationSegment.split(paragraphs)
    accountSetup = setup
    accountSelected = false
    accountFailed = false
    language = Self.language(of: paragraphs)
    index = 0
    segmentCursor = 0
    spokenLocation = nil
    spokenLength = nil
    sentenceProgress = 0
    publish()
  }

  func clear() {
    stop()
    articleID = ""
    title = ""
    source = ""
    paragraphs = []
    segments = []
    index = 0
    segmentCursor = 0
    spokenLocation = nil
    spokenLength = nil
    sentenceProgress = 0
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
    spokenLocation = nil
    spokenLength = nil
    sentenceProgress = 0
    if resume { play() } else { publish() }
  }

  func setRate(_ next: Float) {
    rate = min(2, max(0.5, next))
    UserDefaults.standard.set(rate, forKey: Self.rateKey)
    restartParagraph()
  }

  func setVoice(_ id: String) {
    if id == Self.accountVoiceID {
      guard accountSetup != nil else {
        problem = "This is the device voice. Sign in to use your account voice."
        accountSelected = false
        accountFailed = false
        restartParagraph()
        return
      }
      accountSelected = true
      accountFailed = false
      accountAudio.removeAll()
    } else {
      accountSelected = false
      accountFailed = false
      accountAudio.removeAll()
      voiceID = id
      UserDefaults.standard.set(id, forKey: Self.voiceKey)
    }
    restartParagraph()
  }

  private func restartParagraph() {
    if activeRun == nil { publish() } else { seek(to: index, startPlaying: false) }
  }

  private func stop() {
    interruption = nil
    queue.cancel()
    completion = nil
    pendingDeviceText = nil
    problem = ""
    presented = false
    accountSetup = nil
    accountSelected = false
    accountFailed = false
    stopAccountWork(cancelTasks: true, clearCache: true)
    resetSynthesizer()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    releaseSession()
  }

  func start(paragraphIndex: Int, completion: @escaping @MainActor () -> Void) {
    index = paragraphIndex
    self.completion = completion
    presented = true
    needsRestart = false
    accountPaused = false
    pendingDeviceText = nil
    if accountActive {
      startAccountParagraph(paragraphIndex)
    } else {
      speak()
    }
    publish()
  }

  func cancel() {
    completion = nil
    pendingDeviceText = nil
    resetSynthesizer()
    stopAccountWork(cancelTasks: true, clearCache: false)
  }

  func pause() -> NarrationQueue.TransportState {
    if accountActive {
      accountPaused = true
      if let player = accountPlayer, player.isPlaying { player.pause() }
      return .paused
    }
    if !synthesizer.pauseSpeaking(at: .immediate) {
      needsRestart = true
      resetSynthesizer()
    }
    return .paused
  }

  func resume() -> NarrationQueue.TransportState {
    accountPaused = false
    if accountActive {
      if let player = accountPlayer, !player.isPlaying {
        if !player.play() { accountLoadFailed(AccountFailure.output) }
      }
      return .running
    }
    let words = pendingDeviceText ?? ""
    pendingDeviceText = nil
    if needsRestart || !synthesizer.isPaused || !synthesizer.continueSpeaking() {
      resetSynthesizer()
      speak(words)
    }
    return .running
  }

  private func speak(_ words: String = "") {
    needsRestart = false
    guard paragraphs.indices.contains(index) else { return }
    let original = paragraphs[index]
    let text = words.isEmpty ? original : words
    deviceOffset = original.hasSuffix(text) ? original.utf16.count - text.utf16.count : nil
    let line = AVSpeechUtterance(string: text)
    line.voice = voice()
    line.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * rate)
    line.postUtteranceDelay = 0.22 / Double(rate)
    #if DEBUG
      if ProcessInfo.processInfo.environment["MARGINALIA_MUTED_PLAYBACK"] == "1" {
        line.volume = 0
      }
    #endif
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
    guard let utterance, ObjectIdentifier(utterance) == line, completion != nil else { return }
    self.utterance = nil
    finishItem()
  }

  private func finishItem() {
    guard let done = completion else { return }
    completion = nil
    deviceOffset = nil
    done()
    if queue.checkpoint?.phase == .completed {
      index = 0
      spokenLocation = nil
      spokenLength = nil
      sentenceProgress = 0
      stopAccountWork(cancelTasks: true, clearCache: true)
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

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange,
    utterance: AVSpeechUtterance
  ) {
    let line = ObjectIdentifier(utterance)
    Task { @MainActor in
      guard let current = self.utterance, ObjectIdentifier(current) == line,
        let offset = self.deviceOffset
      else { return }
      self.spokenLocation = offset + range.location
      self.spokenLength = range.length
    }
  }

  private func startAccountParagraph(_ paragraph: Int) {
    stopAccountWork(cancelTasks: true, clearCache: false)
    spokenLocation = nil
    spokenLength = nil
    sentenceProgress = 0
    guard let start = segments.firstIndex(where: { $0.paragraph >= paragraph }),
      segments[start].paragraph == paragraph
    else {
      completeParagraph()
      return
    }
    segmentCursor = start
    let segment = segments[start]
    spokenLocation = segment.range?.location
    spokenLength = segment.range?.length
    loadAccountSegment()
  }

  private func loadAccountSegment() {
    guard accountActive, let setup = accountSetup else {
      accountLoadFailed(AccountFailure.changed)
      return
    }
    let position = segmentCursor
    let article = articleID
    let token = UUID()
    accountToken = token
    accountPreparing = true
    beginGrace()
    startWaiting(token: token)
    publish()
    accountLoad = Task { [weak self] in
      guard let self else { return }
      do {
        let data = try await self.loadAccountClip(position, setup: setup, article: article)
        try Task.checkCancellation()
        guard self.accountToken == token, self.accountActive,
          self.articleID == article, self.segmentCursor == position,
          self.accountSetup?.owner == setup.owner,
          self.accountSetup?.voiceId == setup.voiceId
        else { return }
        try self.playAccountClip(data: data, position: position, token: token)
        self.fillAccount(after: position)
      } catch {
        guard !Task.isCancelled, self.accountToken == token else { return }
        self.accountLoadFailed(error)
      }
    }
  }

  private func loadAccountClip(
    _ position: Int, setup: AccountSetup, article: String, attempts: Int = 3
  ) async throws -> Data {
    guard segments.indices.contains(position) else { throw AccountFailure.unavailable }
    var attempt = 1
    while true {
      if let cached = accountAudio[position] { return cached }
      guard accountSetup?.owner == setup.owner, accountSetup?.voiceId == setup.voiceId,
        accountActive, articleID == article
      else { throw AccountFailure.changed }
      let request: Task<Data, Error>
      if let existing = accountRequests[position] {
        request = existing
      } else {
        let created = Task<Data, Error> { [weak self] in
          guard let self else { throw CancellationError() }
          defer { self.accountRequests[position] = nil }
          try Task.checkCancellation()
          let segment = self.segments[position]
          let prepared = try await self.convexAction(
            "narration:prepare",
            args: ["articleId": article, "text": segment.text, "kind": "prose"],
            setup: setup, article: article)
          try Task.checkCancellation()
          guard let reply = prepared as? [String: Any], let text = reply["text"] as? String else {
            throw AccountFailure.decode
          }
          guard self.accountSetup?.owner == setup.owner,
            self.accountSetup?.voiceId == setup.voiceId, self.accountActive,
            self.articleID == article
          else { throw AccountFailure.changed }
          let audio = try await self.convexAction(
            "speech:clip",
            args: ["articleId": article, "text": text, "voice": setup.voiceId],
            setup: setup, article: article)
          try Task.checkCancellation()
          return try Self.audioData(audio)
        }
        accountRequests[position] = created
        request = created
      }
      do {
        let data = try await request.value
        try Task.checkCancellation()
        accountRequests[position] = nil
        guard accountSetup?.owner == setup.owner, accountSetup?.voiceId == setup.voiceId,
          accountActive, articleID == article
        else { throw AccountFailure.changed }
        accountAudio[position] = data
        pruneAccountAudio(around: position)
        return data
      } catch {
        try Task.checkCancellation()
        accountRequests[position] = nil
        if error is CancellationError { throw error }
        if let failure = error as? AccountFailure {
          switch failure {
          case .changed, .unavailable, .output: throw failure
          case .network, .decode, .refused: break
          }
        }
        guard attempt < attempts else { throw error }
        try await Task.sleep(for: .milliseconds(400 * attempt))
        attempt += 1
      }
    }
  }

  private func pruneAccountAudio(around position: Int) {
    let keep = max(0, position - 1)...(position + Self.ahead + 1)
    accountAudio = accountAudio.filter { keep.contains($0.key) }
  }

  private func fillAccount(after position: Int) {
    accountPrefetch?.cancel()
    guard accountActive, let setup = accountSetup else { return }
    let article = articleID
    accountPrefetch = Task { [weak self] in
      guard let self else { return }
      for next in (position + 1)..<(position + 1 + Self.ahead) {
        if Task.isCancelled { return }
        guard self.segments.indices.contains(next) else { return }
        guard self.accountActive, self.accountSetup?.owner == setup.owner,
          self.accountSetup?.voiceId == setup.voiceId, self.articleID == article
        else { return }
        if self.accountAudio[next] != nil { continue }
        do {
          _ = try await self.loadAccountClip(
            next, setup: setup, article: article, attempts: 1)
        } catch {
          return
        }
        if Task.isCancelled { return }
      }
    }
  }

  private func convexAction(
    _ path: String, args: [String: Any], setup: AccountSetup, article: String
  ) async throws -> Any {
    guard accountActive, accountSetup?.owner == setup.owner,
      accountSetup?.voiceId == setup.voiceId, articleID == article
    else { throw AccountFailure.changed }
    guard let url = AccountSetup.actionURL(setup.convexUrl) else {
      throw AccountFailure.network
    }
    var request = URLRequest(
      url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 45)
    request.httpMethod = "POST"
    request.setValue("Bearer \(setup.token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    let body: [String: Any] = [
      "path": path, "format": "convex_encoded_json", "args": [args],
    ]
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await URLSession.shared.data(for: request)
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      if Task.isCancelled { throw CancellationError() }
      throw AccountFailure.network
    }
    try Task.checkCancellation()
    guard accountSetup?.owner == setup.owner, accountSetup?.voiceId == setup.voiceId,
      accountActive, articleID == article
    else { throw AccountFailure.changed }
    guard let http = response as? HTTPURLResponse else { throw AccountFailure.network }
    if http.statusCode == 401 || http.statusCode == 403 { throw AccountFailure.changed }
    guard (200..<300).contains(http.statusCode) else { throw AccountFailure.network }
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let status = json["status"] as? String
    else { throw AccountFailure.decode }
    if status == "error" {
      let reason =
        (json["errorData"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        ?? (json["errorMessage"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        ?? "Your account voice stopped. Check your connection."
      throw AccountFailure.refused(reason)
    }
    guard status == "success", let value = json["value"] else {
      throw AccountFailure.decode
    }
    return value
  }

  private static func audioData(_ value: Any) throws -> Data {
    let encoded: String?
    if let text = value as? String {
      encoded = text
    } else if let dict = value as? [String: Any] {
      encoded = dict["$bytes"] as? String
    } else {
      encoded = nil
    }
    guard let encoded, let data = Data(base64Encoded: encoded), !data.isEmpty else {
      throw AccountFailure.decode
    }
    return data
  }

  private func playAccountClip(data: Data, position: Int, token: UUID) throws {
    guard accountToken == token, accountActive, segmentCursor == position else {
      throw CancellationError()
    }
    let clip = try AVAudioPlayer(data: data)
    clip.delegate = self
    clip.enableRate = true
    clip.rate = rate
    #if DEBUG
      if ProcessInfo.processInfo.environment["MARGINALIA_MUTED_PLAYBACK"] == "1" {
        clip.volume = 0
      }
    #endif
    guard clip.prepareToPlay() else { throw AccountFailure.output }
    accountPreparing = false
    endGrace()
    stopWaiting()
    stopAccountPlayer()
    accountPlayer = clip
    if !accountPaused {
      guard clip.play() else { throw AccountFailure.output }
    }
    beginFollowingAccount(clip, segment: segments[position])
    publish()
  }

  private func beginFollowingAccount(_ player: AVAudioPlayer, segment: NarrationSegment) {
    followTask?.cancel()
    let cues = segment.sentences
    followTask = Task { [weak self, weak player] in
      while !Task.isCancelled {
        guard let self, let player, self.accountPlayer === player else { return }
        if player.isPlaying, player.duration.isFinite, player.duration > 0,
          player.currentTime.isFinite, let first = cues.first, let last = cues.last
        {
          let portion = min(1, max(0, player.currentTime / player.duration))
          let offset = Double(first.location) + portion * Double(NSMaxRange(last) - first.location)
          let cue = cues.first { offset < Double(NSMaxRange($0)) } ?? last
          let progress = min(
            1, max(0, (offset - Double(cue.location)) / Double(max(1, cue.length))))
          let changed =
            self.spokenLocation != cue.location || self.spokenLength != cue.length
            || abs(self.sentenceProgress - progress) >= 0.01
          self.spokenLocation = cue.location
          self.spokenLength = cue.length
          self.sentenceProgress = progress
          if changed { self.publish() }
        }
        do { try await Task.sleep(for: .milliseconds(550)) } catch { return }
      }
    }
  }

  private func completeParagraph() {
    accountPreparing = false
    endGrace()
    stopWaiting()
    finishItem()
  }

  private func accountLoadFailed(_ error: Error) {
    accountPreparing = false
    endGrace()
    stopWaiting()
    accountToken = UUID()
    accountLoad?.cancel()
    accountLoad = nil
    accountPrefetch?.cancel()
    accountPrefetch = nil
    followTask?.cancel()
    followTask = nil
    stopAccountPlayer()
    accountRequests.removeAll()
    accountAudio.removeAll()
    let reason: String
    if let failure = error as? AccountFailure {
      switch failure {
      case .refused(let message):
        reason = message
      case .output:
        reason = "Audio output stopped. Check your headphones or speaker, then tap Play."
      default:
        reason = "Your account voice stopped. Check your connection."
      }
    } else {
      reason = "Your account voice stopped. Check your connection."
    }
    accountFailed = true
    problem = reason + " The device voice reads from here."
    let fallback = remainingAccountText()
    pendingDeviceText = fallback
    if queue.checkpoint?.phase == .running, completion != nil {
      let words = pendingDeviceText ?? ""
      pendingDeviceText = nil
      speak(words)
    }
    publish()
  }

  private func remainingAccountText() -> String {
    if segments.indices.contains(segmentCursor) {
      let paragraph = segments[segmentCursor].paragraph
      let rest = segments[segmentCursor...].prefix { $0.paragraph == paragraph }
        .map(\.text).joined(separator: " ")
      if !rest.isEmpty { return rest }
    }
    return paragraphs.indices.contains(index) ? paragraphs[index] : ""
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in accountClipFinished(player, flag) }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    Task { @MainActor in
      guard accountPlayer === player else { return }
      accountClipFinished(player, false)
    }
  }

  private func accountClipFinished(_ player: AVAudioPlayer, _ flag: Bool) {
    guard accountPlayer === player else { return }
    accountPlayer = nil
    followTask?.cancel()
    followTask = nil
    guard flag else {
      accountLoadFailed(AccountFailure.network)
      return
    }
    guard accountActive, segments.indices.contains(segmentCursor) else {
      completeParagraph()
      return
    }
    let paragraph = segments[segmentCursor].paragraph
    let next = segmentCursor + 1
    if next < segments.count, segments[next].paragraph == paragraph {
      segmentCursor = next
      let segment = segments[next]
      spokenLocation = segment.range?.location
      spokenLength = segment.range?.length
      sentenceProgress = 0
      publish()
      loadAccountSegment()
    } else {
      completeParagraph()
    }
  }

  private func stopAccountWork(cancelTasks: Bool, clearCache: Bool) {
    if cancelTasks {
      accountLoad?.cancel()
      accountLoad = nil
      accountPrefetch?.cancel()
      accountPrefetch = nil
      accountWaiting?.cancel()
      accountWaiting = nil
      for task in accountRequests.values { task.cancel() }
      accountRequests.removeAll()
      accountToken = UUID()
    }
    followTask?.cancel()
    followTask = nil
    stopAccountPlayer()
    accountPreparing = false
    endGrace()
    if clearCache { accountAudio.removeAll() }
  }

  private func stopAccountPlayer() {
    accountPlayer?.delegate = nil
    accountPlayer?.stop()
    accountPlayer = nil
  }

  private func beginGrace() {
    endGrace()
    grace = UIApplication.shared.beginBackgroundTask { [weak self] in
      MainActor.assumeIsolated {
        guard let self else { return }
        if self.accountActive, self.playing {
          self.accountLoadFailed(AccountFailure.network)
        } else {
          self.endGrace()
        }
      }
    }
  }

  private func endGrace() {
    guard grace != .invalid else { return }
    UIApplication.shared.endBackgroundTask(grace)
    grace = .invalid
  }

  private func startWaiting(token: UUID) {
    accountWaiting?.cancel()
    let patience = self.patience
    accountWaiting = Task { [weak self] in
      while true {
        do { try await Task.sleep(for: patience) } catch { return }
        guard let self, self.accountToken == token, self.accountPreparing else { return }
        if self.playing, self.accountActive, self.away() {
          self.accountLoadFailed(AccountFailure.network)
          return
        }
      }
    }
  }

  private func stopWaiting() {
    accountWaiting?.cancel()
    accountWaiting = nil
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
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyArtist: source.isEmpty ? detail : "\(source) · \(detail)",
      MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(rate) : 0,
    ]
    if let player = accountPlayer, player.duration.isFinite, player.duration > 0 {
      info[MPMediaItemPropertyPlaybackDuration] = player.duration
      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = player.currentTime
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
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

private struct NarrationSegment {
  let paragraph: Int
  let text: String
  let range: NSRange?

  var sentences: [NSRange] {
    guard let range else { return [] }
    let tokenizer = NLTokenizer(unit: .sentence)
    tokenizer.string = text
    let pieces = tokenizer.tokens(for: text.startIndex..<text.endIndex).map {
      let part = NSRange($0, in: text)
      return NSRange(location: range.location + part.location, length: part.length)
    }
    return pieces.isEmpty ? [range] : pieces
  }

  static func split(_ paragraphs: [String], limit: Int = 1000) -> [NarrationSegment] {
    var result: [NarrationSegment] = []
    for (paragraph, line) in paragraphs.enumerated() {
      var rest = line[...]
      var offset = 0
      while !rest.isEmpty {
        let part = head(rest, limit: result.isEmpty ? min(limit, 380) : limit)
        let text = part.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
          let start = part.prefix(while: { $0.isWhitespace }).utf16.count
          let range = NSRange(location: offset + start, length: text.utf16.count)
          result.append(NarrationSegment(paragraph: paragraph, text: text, range: range))
        }
        offset += part.utf16.count
        rest = rest[part.endIndex...]
      }
    }
    return result
  }

  private static func head(_ rest: Substring, limit: Int) -> Substring {
    var end = rest.startIndex
    var sentence: String.Index?
    var space: String.Index?
    var size = 0
    while end < rest.endIndex {
      let ch = rest[end]
      size += ch.utf16.count
      if size > limit { break }
      end = rest.index(after: end)
      if ch.isWhitespace { space = end }
      if size >= limit / 3 {
        let boundary = end == rest.endIndex || rest[end].isWhitespace
        if "。！？".contains(ch) || (boundary && ".!?".contains(ch)) { sentence = end }
      }
    }
    if end == rest.startIndex { end = rest.index(after: end) }
    if end < rest.endIndex { end = sentence ?? space ?? end }
    return rest[..<end]
  }
}
