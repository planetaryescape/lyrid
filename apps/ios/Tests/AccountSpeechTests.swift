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
    for _ in 0..<150 where player.natural && player.playing {
      try await Task.sleep(for: .milliseconds(100))
    }
    XCTAssertFalse(player.natural)
    XCTAssertTrue(player.playing)
    XCTAssertEqual(player.index, 1)
    XCTAssertTrue(player.failure?.contains("device voice") == true)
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
    for _ in 0..<100 where player.natural { try await Task.sleep(for: .milliseconds(20)) }
    XCTAssertFalse(player.natural)
    XCTAssertFalse(player.preparing)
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
