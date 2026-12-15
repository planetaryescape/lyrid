import AVFoundation
import XCTest
import os

@testable import Marginalia

@MainActor final class AccountSpeechTests: XCTestCase {
  func testLongParagraphKeepsTheOriginalWordsAndLocation() {
    let line = String(repeating: "One thought. A second one. ", count: 130)
    let clips = SpeechSegment.split([line, "", "Last sentence."])
    XCTAssertLessThanOrEqual(clips[0].text.utf16.count, 380)
    XCTAssertTrue(clips.allSatisfy { !$0.text.isEmpty && $0.text.utf16.count <= 1000 })
    XCTAssertEqual(clips.last?.paragraph, 2)
    XCTAssertEqual(
      clips.dropLast().map(\.text).joined(separator: " "), line.trimmingCharacters(in: .whitespaces)
    )
    XCTAssertEqual(
      SpeechSegment.split([String(repeating: "x", count: 2100)]).map(\.text).joined().count, 2100)
  }

  func testTheVoiceFollowsTheOriginalTextAcrossRepeatedWordsAndSwitchingToOffline() throws {
    let text = String(repeating: "  The café opened at dawn.  A violin played.  ", count: 60)
    let lines = ["\n  Before dawn ", text, "Goodbye."]
    let reader = AccountReader()
    reader.owner = "reader"
    var story = Story(title: "Voices", paragraphs: lines)
    story.sync = ReaderSync(article: "id")
    story.accountID = reader.owner
    let online = try XCTUnwrap(AccountSpeech(story: story, account: reader))
    online.cursor = 2
    let offline = try XCTUnwrap(LocalSpeech(story: story, selected: "Maeve", resuming: online))
    XCTAssertEqual(
      offline.segments[offline.cursor].range?.location, online.segments[2].range?.location)
    for clips in [online.segments, offline.segments] {
      var end = 0
      for part in clips where part.paragraph == 1 {
        let range = try XCTUnwrap(part.range)
        XCTAssertGreaterThanOrEqual(range.location, end)
        XCTAssertEqual((text as NSString).substring(with: range), part.text)
        end = NSMaxRange(range)
      }
      XCTAssertEqual(end, text.utf16.count - 2)
    }
  }

  func testSentenceCuesPreserveParagraphOffsetsAcrossClips() throws {
    let text = String(repeating: "A café by the sea. A story about a house. ", count: 50)
    let segments = SpeechSegment.split([text], limit: 420)
    XCTAssertGreaterThan(segments.count, 1)
    let cues = segments.flatMap(\.sentences)
    XCTAssertEqual(cues.count, 100)
    for (i, range) in cues.enumerated() {
      XCTAssertEqual(
        (text as NSString).substring(with: range).trimmed,
        i.isMultiple(of: 2) ? "A café by the sea." : "A story about a house.")
    }
  }

  func testTheLineOnlyMovesWhenTheVoiceLeavesTheReadingArea() {
    let line = SpokenLine(center: 800)
    XCTAssertNil(line.target(top: -450, origin: 40, height: 600))
    XCTAssertEqual(line.target(top: -50, origin: 40, height: 600), 648)
    XCTAssertNil(line.target(top: 0, origin: 0, height: 0))
  }

  func testDeviceOnlyTextCannotUseAccountAudio() {
    let reader = AccountReader()
    reader.owner = "me"
    var story = Story(title: "Local", paragraphs: ["Text"])
    XCTAssertNil(AccountSpeech(story: story, account: reader))
    story.accountID = "someone else"
    story.sync = ReaderSync(article: "id")
    XCTAssertNil(AccountSpeech(story: story, account: reader))
  }

  func testAccountVoiceUsesPreparedParagraphAndNoMarginText() async throws {
    let reader = AccountReader()
    reader.owner = "me"
    let story = Story(
      title: "Article", paragraphs: ["An idea."], accountID: "me",
      sync: ReaderSync(article: "id"), notes: [0: "Private"])
    let speech = try XCTUnwrap(AccountSpeech(story: story, account: reader))
    var calls = [String]()
    reader.transport = { _, path, args in
      calls.append(path)
      switch path {
      case "userSettings:getSpeechVoice": return Data(#"{"selected":"heart","voices":[]}"#.utf8)
      case "narration:prepare":
        XCTAssertEqual(args["text"] as? String, "An idea.")
        return Data(#"{"text":"Prepared"}"#.utf8)
      case "speech:clip":
        XCTAssertEqual(args["text"] as? String, "Prepared")
        XCTAssertEqual(args["voice"] as? String, "heart")
        return Data(#""YWJj""#.utf8)
      default: throw ReaderError.service
      }
    }
    let audio = try await speech.load()
    XCTAssertEqual(audio, Data("abc".utf8))
    _ = try await speech.load()
    XCTAssertEqual(calls, ["userSettings:getSpeechVoice", "narration:prepare", "speech:clip"])
  }

  func testFailedPrefetchRetriesAndReadyNextClipSurvivesSeek() async throws {
    let reader = AccountReader()
    reader.owner = "me"
    let story = Story(
      title: "Test", paragraphs: ["A", "B", "C"], accountID: "me", sync: ReaderSync(article: "id"))
    let speech = try XCTUnwrap(AccountSpeech(story: story, account: reader))
    var attempts = [String: Int]()
    reader.transport = { _, path, args in
      switch path {
      case "userSettings:getSpeechVoice": return Data(#"{"selected":"heart","voices":[]}"#.utf8)
      case "narration:prepare":
        let text = try XCTUnwrap(args["text"] as? String)
        attempts[text, default: 0] += 1
        if text == "B" && attempts[text] == 1 { throw ReaderError.service }
        return try JSONEncoder().encode(["text": text])
      case "speech:clip": return Data(#""YWJj""#.utf8)
      default: throw ReaderError.service
      }
    }
    _ = try await speech.load()
    for _ in 0..<100 where attempts["B"] == nil { await Task.yield() }
    XCTAssertEqual(attempts["B"], 1)
    speech.cursor = 1
    _ = try await speech.load()
    for _ in 0..<100 where attempts["C"] == nil { await Task.yield() }
    speech.seek(2)
    _ = try await speech.load()
    XCTAssertEqual(attempts, ["A": 1, "B": 2, "C": 1])
  }

  private func reply(_ path: String, _ args: [String: Any]) throws -> Data {
    switch path {
    case "userSettings:getSpeechVoice": return Data(#"{"selected":"heart","voices":[]}"#.utf8)
    case "narration:prepare":
      return try JSONEncoder().encode(["text": XCTUnwrap(args["text"] as? String)])
    case "speech:clip": return Data(#""YWJj""#.utf8)
    default: throw ReaderError.service
    }
  }

  private func speech(_ lines: [String]) throws -> (AccountSpeech, AccountReader) {
    let reader = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    reader.owner = "me"
    let story = Story(
      title: "Test", paragraphs: lines, accountID: "me", sync: ReaderSync(article: "id"))
    return (try XCTUnwrap(AccountSpeech(story: story, account: reader)), reader)
  }

  func testSeveralClipsAreReadyBeforeThePhoneSleeps() async throws {
    let (speech, reader) = try speech((0..<9).map { "Line \($0)" })
    var clips = [String]()
    reader.transport = { _, path, args in
      if path == "speech:clip" { clips.append(args["text"] as? String ?? "") }
      return try self.reply(path, args)
    }
    _ = try await speech.load()
    for _ in 0..<200 where clips.count < 5 { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertEqual(clips, (0..<5).map { "Line \($0)" })
    reader.transport = { _, _, _ in throw ReaderError.service }
    for position in 1..<5 {
      speech.cursor = position
      _ = try await speech.load()
    }
  }

  func testAClipThatFailsOnceIsTriedAgain() async throws {
    let (speech, reader) = try speech(["Only line"])
    var tries = 0
    reader.transport = { _, path, args in
      if path == "speech:clip" {
        tries += 1
        if tries == 1 { throw Refusal(reason: "The voice is busy.") }
      }
      return try self.reply(path, args)
    }
    let clip = try await speech.load()
    XCTAssertEqual(clip, Data("abc".utf8))
    XCTAssertEqual(tries, 2)
  }
}

@MainActor final class NarratorTests: XCTestCase {
  private let long = String(repeating: "A calm sentence to read aloud. ", count: 40)

  func testTheDeviceVoiceTakesOverWhenTheAccountVoiceFails() async throws {
    let reader = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    reader.owner = "me"
    reader.transport = { _, _, _ in throw ReaderError.service }
    let player = Narrator()
    defer { player.stop() }
    player.start(
      Story(
        title: "Test", paragraphs: [long, long], accountID: "me", sync: ReaderSync(article: "id")),
      at: 1, account: reader)
    XCTAssertTrue(player.natural)
    for _ in 0..<150 where player.fromAccount && player.playing {
      try await Task.sleep(for: .milliseconds(100))
    }
    XCTAssertFalse(player.fromAccount)
    XCTAssertEqual(player.voiceName, "Maeve")
    XCTAssertTrue(player.playing)
    XCTAssertEqual(player.index, 1)
    XCTAssertTrue(player.failure?.contains("device voice") == true)
  }

  func testSkippingWhilePausedChangesPositionWithoutSpeakingOrRequestingAnotherClip() async throws {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    var requests = 0
    account.transport = { _, _, _ in
      requests += 1
      throw ReaderError.service
    }
    let player = Narrator()
    defer { player.stop() }
    let story = Story(
      title: "Test", paragraphs: [long, long, long], accountID: "me",
      sync: ReaderSync(article: "id"))
    player.start(story, at: 0, account: account)
    player.pause()
    player.seek(2)
    XCTAssertEqual(player.index, 2)
    XCTAssertFalse(player.playing)
    player.previous()
    XCTAssertEqual(player.index, 1)
    XCTAssertFalse(player.playing)
    try await Task.sleep(for: .milliseconds(100))
    XCTAssertEqual(requests, 0)
    player.start(story, at: 2)
    XCTAssertTrue(player.playing)
  }

  func testRemovingHeadphonesPausesOnTheMainThread() async throws {
    let player = Narrator()
    defer { player.stop() }
    player.start(Story(title: "Test", paragraphs: [long]), at: 0)
    XCTAssertTrue(player.playing)
    let main = OSAllocatedUnfairLock<Bool?>(initialState: nil)
    withObservationTracking {
      _ = player.playing
    } onChange: {
      main.withLock { $0 = Thread.isMainThread }
    }
    await Task.detached {
      NotificationCenter.default.post(
        name: AVAudioSession.routeChangeNotification, object: nil,
        userInfo: [
          AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable
            .rawValue
        ])
    }.value
    for _ in 0..<100 where player.playing { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertFalse(player.playing)
    XCTAssertEqual(main.withLock { $0 }, true)
  }

  func testTheDeviceVoiceTakesOverWhenALockedPhoneStallsTheAccountVoice() async throws {
    let reader = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    reader.owner = "me"
    reader.transport = { _, _, _ in
      try await Task.sleep(for: .seconds(60))
      throw ReaderError.service
    }
    let player = Narrator()
    defer { player.stop() }
    var locked = false
    player.patience = .milliseconds(50)
    player.away = { locked }
    player.start(
      Story(title: "Test", paragraphs: [long], accountID: "me", sync: ReaderSync(article: "id")),
      at: 0, account: reader)
    try await Task.sleep(for: .milliseconds(200))
    XCTAssertTrue(player.preparing)
    XCTAssertTrue(player.natural)
    locked = true
    for _ in 0..<100 where player.fromAccount { try await Task.sleep(for: .milliseconds(20)) }
    XCTAssertFalse(player.fromAccount)
    XCTAssertEqual(player.voiceName, "Maeve")
    XCTAssertTrue(player.playing)
  }

  func testOnlyARealAudioFailureIsShownWhenListeningStops() {
    let player = Narrator()
    player.release = {
      throw NSError(
        domain: NSOSStatusErrorDomain, code: AVAudioSession.ErrorCode.isBusy.rawValue)
    }
    player.stop()
    XCTAssertNil(player.failure)
    player.release = {
      throw NSError(
        domain: NSOSStatusErrorDomain, code: AVAudioSession.ErrorCode.unspecified.rawValue)
    }
    player.stop()
    XCTAssertNotNil(player.failure)
  }
}
