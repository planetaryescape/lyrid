import XCTest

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
}
