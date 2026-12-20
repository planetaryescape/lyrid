import XCTest
import AVFoundation

@testable import Marginalia

@MainActor private final class FakeClip: VoiceClip {
  var ended: ((Bool) -> Void)?
  private(set) var playing = false
  func play() throws { playing = true }
  func stop() { playing = false }
}

@MainActor final class VoiceSampleTests: XCTestCase {
  private var calls = [String]()
  private var clips = [FakeClip]()

  private func samples() -> VoiceSamples {
    let samples = VoiceSamples()
    samples.open = { _ in
      let clip = FakeClip()
      self.clips.append(clip)
      return clip
    }
    return samples
  }

  private func reader(refusing: String? = nil) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { _, path, args in
      self.calls.append("\(path) \(args["voice"] as? String ?? args["kind"] as? String ?? "")")
      if let refusing { throw Refusal(reason: refusing) }
      XCTAssertEqual(Array(args.keys), ["voice"])
      return Data(#""YWJj""#.utf8)
    }
    return account
  }

  func testInstalledVoicesNeverWaitOnTheMainThread() async throws {
    let main = try await DeviceVoices.lookup { Thread.isMainThread }
    XCTAssertFalse(main)
  }

  func testASlowVoiceSearchCanTimeOutAndBeTriedAgain() async throws {
    let never = DispatchSemaphore(value: 0)
    do {
      _ = try await DeviceVoices.lookup(within: .milliseconds(80)) {
        _ = never.wait(timeout: .now() + 4)
        return "Too late"
      }
      XCTFail("The search should time out")
    } catch is DeviceVoices.Unavailable {}
    never.signal()
    let result = try await DeviceVoices.lookup { "Ready" }
    XCTAssertEqual(result, "Ready")
  }

  func testBundledChoicesStayAvailableWhenTheVoiceListFails() async throws {
    let menu = DeviceVoiceMenu()
    let expected = ["", "Maeve", "Hugh", "Zoey", "Miles"]
    XCTAssertEqual(menu.voices.map(\.id), expected)
    menu.refresh { throw DeviceVoices.Unavailable() }
    await menu.request?.value
    XCTAssertTrue(menu.failed)
    XCTAssertEqual(menu.voices.map(\.id), expected)
    menu.refresh { [.init(id: "a", name: "A", detail: "English")] }
    await menu.request?.value
    XCTAssertFalse(menu.failed)
    XCTAssertEqual(menu.voices.map(\.id), expected + ["a"])
  }

  func testStoppingWhileFindingAVoiceDoesNotStartAPreview() async throws {
    let preview = VoicePreview()
    let search = AsyncStream<Void>.makeStream()
    let started = AsyncStream<Void>.makeStream()
    preview.findVoice = { _, _ in
      started.continuation.yield(())
      for await _ in search.stream { break }
      throw DeviceVoices.Unavailable()
    }
    preview.play(selected: "system", rate: 1)
    for await _ in started.stream { break }
    let pending = try XCTUnwrap(preview.request)
    preview.stop()
    search.continuation.finish()
    await pending.value
    XCTAssertNil(preview.problem)
    XCTAssertFalse(preview.playing)
  }

  func testAStalledInstalledVoiceLeavesTheReaderAtTheParagraph() async throws {
    let player = Narrator()
    defer { player.stop() }
    player.activate = { _ in }
    player.release = { _ in }
    player.findVoice = { _, _ in throw DeviceVoices.Unavailable() }
    let story = Story(title: "The ferry", paragraphs: ["One.", "Two."])
    player.story = story
    player.index = 1
    player.chooseDeviceVoice("system")
    player.resume()
    let deadline = ContinuousClock.now + .seconds(2)
    while player.failure == nil, ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertNotNil(player.failure)
    XCTAssertFalse(player.preparing)
    XCTAssertFalse(player.playing)
    XCTAssertEqual(player.story?.id, story.id)
    XCTAssertEqual(player.index, 1)
  }

  func testPreviewsDoNotSendAnyTextOrArticleID() async {
    let (samples, account, player) = (samples(), reader(), Narrator())
    samples.toggle("heart", account, player)
    XCTAssertEqual(samples.voice, "heart")
    await VoiceSamples.turn?.value
    XCTAssertTrue(samples.speaking)
    samples.toggle("bella", account, player)
    XCTAssertFalse(clips[0].playing)
    await VoiceSamples.turn?.value
    XCTAssertTrue(clips[1].playing)
    XCTAssertEqual(calls, ["speech:sample heart", "speech:sample bella"])
    clips[1].ended?(true)
    XCTAssertNil(samples.voice)
  }

  func testQuickPressesOnlyAskForTheLastVoice() async {
    let (samples, account, player) = (samples(), reader(), Narrator())
    for voice in ["heart", "bella", "adam"] { samples.toggle(voice, account, player) }
    await VoiceSamples.turn?.value
    XCTAssertEqual(calls, ["speech:sample adam"])
    samples.toggle("adam", account, player)
    XCTAssertNil(samples.voice)
    XCTAssertFalse(clips[0].playing)
  }

  func testPausesListeningAndShowsWhyASampleFailed() async {
    let (samples, player) = (samples(), Narrator())
    player.playing = true
    samples.toggle("heart", reader(refusing: "No credit."), player)
    XCTAssertFalse(player.playing)
    await VoiceSamples.turn?.value
    XCTAssertEqual(samples.failure?.text, "No credit.")
    XCTAssertEqual(samples.failure?.voice, "heart")
    XCTAssertNil(samples.voice)
    samples.leave(player)
    XCTAssertFalse(player.playing)
  }

  func testASampleIsDroppedWhenTheAccountChanges() async {
    let (samples, account) = (samples(), reader())
    samples.toggle("heart", account, Narrator())
    account.owner = "someone else"
    samples.silence()
    await VoiceSamples.turn?.value
    XCTAssertTrue(calls.isEmpty)
    XCTAssertTrue(clips.isEmpty)
  }

  func testLeavingSamplesAfterAnInterruptionDoesNotStartTheArticle() async {
    let (samples, player) = (samples(), Narrator())
    player.story = Story(title: "A", paragraphs: ["Read on"])
    player.playing = true
    samples.toggle("heart", reader(), player)
    samples.listenStarted()
    samples.leave(player)
    await VoiceSamples.turn?.value
    XCTAssertFalse(player.playing)
    XCTAssertTrue(clips.isEmpty)
  }

  func testLocalFallbackContinuesInTheSameParagraphAfterTheLastPaidClip() throws {
    let account = reader()
    let paragraph = String(repeating: "The ferry came back across the river. ", count: 75)
    let story = Story(
      title: "Crossing", paragraphs: [paragraph, "Finished."], accountID: account.owner,
      sync: ReaderSync(article: "ferry"))
    let source = try XCTUnwrap(AccountSpeech(story: story, account: account))
    source.cursor = 1
    let local = try XCTUnwrap(LocalSpeech(story: story, selected: "Maeve", resuming: source))
    XCTAssertEqual(local.rest(of: 0), source.rest(of: 0))
    XCTAssertGreaterThan(local.cursor, 0)
    local.seek(0)
    XCTAssertEqual(local.rest(of: 0), paragraph.trimmed)
  }

  func testAReleasedPreviewCannotDeactivateTheNewReader() async throws {
    let session = ReadingAudioSession()
    let old = UUID()
    let current = UUID()
    let wave = try EnglishSpeech.wave(Array(repeating: 0, count: 24_000))
    try await session.activate(old)
    try await session.activate(current)
    try await session.release(old)
    await XCTAssertThrowsErrorAsync(
      try await session.prepare(wave, rate: 1, for: old)
    ) { XCTAssertTrue($0 is CancellationError) }
    let clip = try await session.prepare(wave, rate: 1.5, for: current)
    XCTAssertEqual(clip.rate, 1.5, accuracy: 0.01)
    clip.stop()
    try await session.release(current)
  }

  func testAClipCanRecoverWhenTheAudioRouteIsChanging() async throws {
    let session = ReadingAudioSession.shared
    let id = UUID()
    let wave = try EnglishSpeech.wave(Array(repeating: 0, count: 12_000))
    try await session.activate(id)
    var starts = 0
    let clip = try await ReadingAudioSession.startClip(wave, rate: 1.5, for: id) { _ in
      starts += 1
      return starts == 2
    }
    XCTAssertEqual(starts, 2)
    XCTAssertEqual(clip.rate, 1.5, accuracy: 0.01)
    clip.stop()
    try await session.release(id)
  }

  func testCancellingDuringOutputRecoveryPreventsFurtherStarts() async throws {
    let session = ReadingAudioSession.shared
    let id = UUID()
    let wave = try EnglishSpeech.wave(Array(repeating: 0, count: 12_000))
    try await session.activate(id)
    var starts = 0
    let playback = Task {
      try await ReadingAudioSession.startClip(wave, rate: 1, for: id) { _ in
        starts += 1
        withUnsafeCurrentTask { $0?.cancel() }
        return false
      }
    }
    do {
      _ = try await playback.value
      XCTFail("Cancelled playback must stop")
    } catch is CancellationError {}
    XCTAssertEqual(starts, 1)
    try await session.release(id)
  }

  func testARealPreviewReachesTheEnd() async throws {
    let sample = SpokenClip(try EnglishSpeech.wave(Array(repeating: 0, count: 12_000)))
    defer { sample.stop() }
    var played: Bool?
    sample.ended = { played = $0 }
    try await sample.play()
    for _ in 0..<100 where played == nil { try await Task.sleep(for: .milliseconds(50)) }
    XCTAssertEqual(played, true)
  }

  func testLocalWaveHasTheLengthAndFormatExpectedByThePlayer() throws {
    let wave = try EnglishSpeech.wave(Array(repeating: 0.2, count: 24_000))
    let player = try AVAudioPlayer(data: wave)
    XCTAssertEqual(player.duration, 1, accuracy: 0.001)
    XCTAssertEqual(player.numberOfChannels, 1)
    XCTAssertThrowsError(try EnglishSpeech.wave([]))
  }

  func testLocalSpeechKeepsOneClipReadyAndSeeksByParagraph() async throws {
    let story = Story(title: "Rain", paragraphs: ["A long walk.", "Rain again.", "At last, home."])
    let voice = try XCTUnwrap(
      LocalSpeech(story: story, selected: "Maeve") { text, voice in
        XCTAssertEqual(voice, .maeve)
        return Data(text.utf8)
      })
    let first = try await voice.load()
    XCTAssertEqual(String(decoding: first, as: UTF8.self), "A long walk.")
    voice.seek(2)
    let last = try await voice.load()
    XCTAssertEqual(String(decoding: last, as: UTF8.self), "At last, home.")
    XCTAssertEqual(voice.rest(of: 2), "At last, home.")
    XCTAssertNil(LocalSpeech(story: story, selected: "installed"))
  }

  func testBundledEnglishVoiceCanReadOffline() async throws {
    guard ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1" else {
      throw XCTSkip()
    }
    let text = "He smiled, then turned back to the rain."
    let bytes = try await EnglishSpeech.shared.render(text, with: .maeve)
    let player = try AVAudioPlayer(data: bytes)
    XCTAssertGreaterThan(player.duration, 1)
    XCTAssertLessThan(player.duration, 15)
  }

  func testAFailedVoiceChangeKeepsTheOldVoice() async {
    let catalogue = VoiceCatalogue(
      selected: "heart", voices: [.init(id: "heart", name: "Heart", character: "Warm")])
    let choice = VoiceChoice(catalogue)
    let account = reader(refusing: "No.")
    let changed = await choice.choose("bella", account)
    XCTAssertFalse(changed)
    XCTAssertEqual(choice.selected, "heart")
    XCTAssertEqual(choice.failed, "bella")
  }
}
