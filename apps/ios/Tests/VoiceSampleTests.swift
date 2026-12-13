import XCTest

@testable import Marginalia

@MainActor private final class FakeClip: VoiceClip {
  var ended: (() -> Void)?
  private(set) var playing = false
  func play() throws { playing = true }
  func stop() { playing = false }
}

@MainActor final class VoiceSampleTests: XCTestCase {
  private let source = VoiceSamples.Source(article: "a", text: "An idea.", kind: "heading")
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
      if path == "narration:prepare" { return Data(#"{"text":"Spoken"}"#.utf8) }
      if let refusing { throw Refusal(reason: refusing) }
      XCTAssertEqual(args["text"] as? String, "Spoken")
      return Data(#""YWJj""#.utf8)
    }
    return account
  }

  func testPlaysOneSampleAtATimeAndPreparesTheWordsOnce() async {
    let (samples, account, player) = (samples(), reader(), Narrator())
    samples.toggle("heart", source, account, player)
    XCTAssertEqual(samples.voice, "heart")
    await VoiceSamples.turn?.value
    XCTAssertTrue(samples.speaking)
    samples.toggle("bella", source, account, player)
    XCTAssertFalse(clips[0].playing)
    await VoiceSamples.turn?.value
    XCTAssertTrue(clips[1].playing)
    XCTAssertEqual(calls, ["narration:prepare heading", "speech:clip heart", "speech:clip bella"])
    clips[1].ended?()
    XCTAssertNil(samples.voice)
  }

  func testQuickPressesOnlyAskForTheLastVoice() async {
    let (samples, account, player) = (samples(), reader(), Narrator())
    for voice in ["heart", "bella", "adam"] { samples.toggle(voice, source, account, player) }
    await VoiceSamples.turn?.value
    XCTAssertEqual(calls, ["narration:prepare heading", "speech:clip adam"])
    samples.toggle("adam", source, account, player)
    XCTAssertNil(samples.voice)
    XCTAssertFalse(clips[0].playing)
  }

  func testPausesListeningAndShowsWhyASampleFailed() async {
    let (samples, player) = (samples(), Narrator())
    player.playing = true
    samples.toggle("heart", source, reader(refusing: "No credit."), player)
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
    samples.toggle("heart", source, account, Narrator())
    account.owner = "someone else"
    samples.silence()
    await VoiceSamples.turn?.value
    XCTAssertTrue(calls.isEmpty)
    XCTAssertTrue(clips.isEmpty)
  }

  func testReadsFromTheLastArticleOpenedOnThisAccount() {
    func story(_ id: String, owner: String, opened: Double) -> Story {
      var story = Story(
        title: id, paragraphs: ["First.", "Second."], accountID: owner,
        sync: ReaderSync(article: id))
      let time = ReadingTime(
        id: UUID(), start: .init(timeIntervalSince1970: 0),
        end: .init(timeIntervalSince1970: opened))
      story.readingTimes = [time.id: time]
      story.position = 1
      return story
    }
    let stories = [
      story("old", owner: "me", opened: 1), story("new", owner: "me", opened: 2),
      story("theirs", owner: "them", opened: 3), Story(title: "Local", paragraphs: ["Text"]),
    ]
    let found = VoiceSamples.Source.from(Narrator(), stories, owner: "me")
    XCTAssertEqual(found, .init(article: "new", text: "Second.", kind: "prose"))
    XCTAssertNil(VoiceSamples.Source.from(Narrator(), stories, owner: nil))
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
