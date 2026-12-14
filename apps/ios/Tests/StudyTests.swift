import XCTest

@testable import Marginalia

enum StudyFixture {
  static func story(_ lines: [String], reference: String = "John 3:16-18") -> Story {
    var story = Story(title: reference, paragraphs: lines)
    story.scripture = Scripture(reference: reference, translation: "web", displayVersionId: 111)
    story.accountID = "reader"
    story.sync = ReaderSync(article: "article")
    return story
  }

  static let john = story(["3:16 Study one", "3:17 Study two", "3:18 Study three"])

  @MainActor static func account(
    _ transport: @escaping (String, String, [String: Any]) async throws -> Data
  ) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "reader"
    account.transport = transport
    return account
  }

  static func run(_ id: String, _ status: String, extra: String = "") -> String {
    """
    {"runId":"\(id)","status":"\(status)","errorCode":null,"modelId":"m","outcome":"findings","coverage":[{"lens":"exegesis","status":"findings","reason":"Reviewed","reviewedSourceIds":["web","aquifer-open-study-notes"]}],"evidenceSetHash":"e","teaching":null,"teachingState":"empty","sources":[{"evidenceId":"web-1","title":"World English Bible","referenceKey":"JHN.3.16-JHN.3.18"}]\(extra)}
    """
  }

  static func study(active: String, published: String = "null", hash: String = "h") -> Data {
    Data(
      """
      {"studyId":"s","articleId":"article","selection":{"referenceKey":"JHN.3.16","startVerseId":"JHN.3.16","endVerseId":"JHN.3.16","versificationId":"web"},"sourceHash":"\(hash)","activeRun":\(active),"publishedRun":\(published)}
      """.utf8)
  }
}

final class PassageReferenceTests: XCTestCase {
  func testCitationsMatchTheWebsite() {
    let cases = [
      "See 1 John 1:1 and Psalm 23, also Rom 8": ["1JN.1.1", "PSA.23", "ROM.8"],
      "Compare (Romans 8:1-4; Song of Songs 2:1) with ROM 8:1–4.": ["ROM.8.1-ROM.8.4", "SNG.2.1"],
      "John 1:1-2:3": [],
      "Genesis 1-3 and Genesis 1-5, John 22, JHN 3:16": ["GEN.1-GEN.3", "JHN.3.16"],
      "11 John 1": ["JHN.1"],
      "xJohn 3:16 John 3:16a Jude 1:3": ["JUD.1.3"],
      "1 corinthians 13 and Matthew 5 - 7 and John 3:200": ["1CO.13", "MAT.5-MAT.7"],
    ]
    for (text, keys) in cases {
      XCTAssertEqual(PassageReference.cited(in: text).map(\.key), keys, text)
    }
    let many = (1...12).map { "John \($0)" }.joined(separator: ", ")
    XCTAssertEqual(PassageReference.cited(in: many).count, 8)
  }

  func testKeysReadBackOnlyWhenTheyAreExact() {
    XCTAssertEqual(PassageReference.label("JHN.1.1-JHN.1.2"), "John 1:1–2")
    XCTAssertEqual(
      PassageReference.named(in: "Variant at 1JN.4.8, then JHN.1.1-JHN.1.2. ABC.1.2 stays."),
      "Variant at 1 John 4:8, then John 1:1–2. ABC.1.2 stays.")
    XCTAssertEqual(PassageReference.label("1JN.1"), "1 John 1")
    for key in [
      "JHN.1.1-JHN.2.3", "JHN.1.1-2.3", "JHN.1.1-JHN.1.2.3", "JHN.1.1-extra", "JHN.1.1-ROM.1.2",
    ] {
      XCTAssertNil(PassageReference(key: key), key)
      XCTAssertEqual(PassageReference.label(key), key)
    }
  }

  func testAVerseLeadsToItsParagraph() {
    let story = StudyFixture.story(["A title", "3:16 Study one", "3:17 Study two"])
    XCTAssertEqual(story.paragraph(ofVerse: "JHN.3.17"), 2)
    XCTAssertNil(story.paragraph(ofVerse: "JHN.4.17"))
    XCTAssertNil(story.paragraph(ofVerse: "ROM.3.17"))
  }
}

final class StudySourceTests: XCTestCase {
  func testTheHashMatchesTheServer() {
    XCTAssertEqual(
      StudySource.hash(
        "3:16 For “God” / so\n\n3:17 \"x\" \\ \t\u{1}\u{8}\u{C}\u{2028}é😀\u{7F}",
        "<p id=\"JHN.3.16\"><sup>3:16</sup> a</p>"),
      "64dde7204dde797e08be2bf14e3a8509537c4534090500b83fb905f8f96aa3de")
    XCTAssertEqual(
      StudySource.hash(nil, nil),
      "439083f38956ba51ece90631552c6ea23c5c29570d3d5710e408e77e01ba7375")
  }
}

final class StudySelectionTests: XCTestCase {
  func testAShortPassageIsSuggestedWhole() throws {
    let range = try XCTUnwrap(StudySelection.suggested(in: StudyFixture.john))
    let selection = try StudySelection(from: range.first, to: range.last, in: StudyFixture.john)
    XCTAssertEqual(selection.referenceKey, "JHN.3.16-JHN.3.18")
    XCTAssertEqual(selection.startVerseId, "JHN.3.16")
    XCTAssertEqual(selection.endVerseId, "JHN.3.18")
    XCTAssertEqual(selection.versificationId, "web")
  }

  func testALongPassageStartsAtTheReadersPlace() throws {
    var story = StudyFixture.story((1...50).map { "1:\($0) Study" }, reference: "Psalms 1")
    story.position = 12
    let range = try XCTUnwrap(StudySelection.suggested(in: story))
    XCTAssertEqual(range.first.verse, 13)
    XCTAssertEqual(range.last.verse, 13)
    let verses = story.studyVerses
    XCTAssertThrowsError(try StudySelection(from: verses[0], to: verses[40], in: story))
    XCTAssertNoThrow(try StudySelection(from: verses[0], to: verses[39], in: story))
  }

  func testGapsChaptersAndBackwardRangesAreRefused() {
    let gap = StudyFixture.story(["3:16 One", "3:18 Three"])
    XCTAssertThrowsError(
      try StudySelection(from: gap.studyVerses[0], to: gap.studyVerses[1], in: gap))
    let two = StudyFixture.story(["1:1 One", "2:1 Two"], reference: "John 1-2")
    XCTAssertThrowsError(
      try StudySelection(from: two.studyVerses[0], to: two.studyVerses[1], in: two))
    let john = StudyFixture.john
    XCTAssertThrowsError(
      try StudySelection(from: john.studyVerses[2], to: john.studyVerses[0], in: john))
  }
}

@MainActor final class StudyDeskTests: XCTestCase {
  func testStartSendsTheHashOfTheSavedTextAndNoWords() async throws {
    var sent: [String: Any]?
    let account = StudyFixture.account { _, path, args in
      if path == "readerBootstrap:get" {
        return Data(#"{"article":{"content":"3:16 Study one"},"isBook":false}"#.utf8)
      }
      XCTAssertEqual(path, "scriptureStudy:start")
      sent = args
      return Data(#"{"studyId":"s","runId":"r","admission":"started"}"#.utf8)
    }
    let story = StudyFixture.john
    let selection = try StudySelection(
      from: story.studyVerses[0], to: story.studyVerses[0], in: story)
    let id = await StudyDesk().start(selection, story, account)
    XCTAssertEqual(id, "s")
    let args = try XCTUnwrap(sent)
    XCTAssertEqual(Set(args.keys), ["articleId", "selection", "sourceHash", "requestKey"])
    XCTAssertEqual(args["sourceHash"] as? String, StudySource.hash("3:16 Study one", nil))
  }

  func testARefusedStartSaysWhatToDo() async throws {
    let story = StudyFixture.john
    let selection = try StudySelection(
      from: story.studyVerses[0], to: story.studyVerses[0], in: story)
    let desk = StudyDesk()
    let account = StudyFixture.account { _, _, _ in throw ReaderError.service }
    let id = await desk.start(selection, story, account)
    XCTAssertNil(id)
    XCTAssertEqual(desk.problem, StudyDesk.refused)
    XCTAssertFalse(desk.starting)
  }

  func testAnotherReadersPassageIsNeverStudied() async {
    let account = StudyFixture.account { _, path, _ in
      XCTFail("Called \(path)")
      throw ReaderError.service
    }
    account.owner = "someone else"
    let desk = StudyDesk()
    await desk.load(StudyFixture.john, account)
    XCTAssertFalse(desk.loaded)
  }
}

@MainActor final class StudySessionTests: XCTestCase {
  func testWatchingStopsWhenTheStudyEnds() async {
    var polls = 0
    let account = StudyFixture.account { _, path, _ in
      XCTAssertEqual(path, "scriptureStudy:get")
      polls += 1
      let done = polls >= 3
      let run = StudyFixture.run("r", done ? "complete" : "running")
      return StudyFixture.study(active: run, published: done ? run : "null")
    }
    let session = StudySession("s")
    await session.load(account)
    XCTAssertTrue(session.running)
    await session.watch(account, every: .milliseconds(1))
    XCTAssertEqual(polls, 3)
    XCTAssertEqual(session.published?.runId, "r")
    XCTAssertEqual(session.published?.usesAquifer, true)
  }

  func testALostConnectionKeepsTheStudyOnScreen() async {
    var fails = false
    let account = StudyFixture.account { _, _, _ in
      if fails { throw ReaderError.service }
      return StudyFixture.study(active: StudyFixture.run("r", "running"))
    }
    let session = StudySession("s")
    await session.load(account)
    fails = true
    await session.load(account)
    XCTAssertTrue(session.lost)
    XCTAssertNotNil(session.study)
    XCTAssertFalse(session.failed)
  }

  func testAChangedTextMakesAStudyOutOfDate() async {
    let account = StudyFixture.account { _, _, _ in
      StudyFixture.study(active: "null", hash: "old")
    }
    let session = StudySession("s")
    await session.load(account)
    XCTAssertTrue(session.outdated("new"))
    XCTAssertFalse(session.outdated("old"))
    XCTAssertFalse(session.outdated(nil))
  }

  func testSourcesAreNumberedOnceInOrder() async {
    let finding = """
      {"findingId":"f","lens":"literary","anchor":{"verseId":"JHN.3.16","referenceKey":"JHN.3.16","quote":"Study"},"observation":"o","consequence":"c","interpretations":[],"evidenceIds":["web-1","note-1"],"limitations":[],"relatedPassages":[{"evidenceId":"related-1","referenceKey":"ROM.5.8","relation":"thematic_parallel","explanation":"x"}]}
      """
    let account = StudyFixture.account { _, path, _ in
      switch path {
      case "scriptureStudy:get":
        let run = StudyFixture.run("r", "complete")
        return StudyFixture.study(active: run, published: run)
      case "scriptureStudy:findings":
        return Data(#"{"page":[\#(finding)],"isDone":true,"continueCursor":""}"#.utf8)
      default:
        return Data(
          #"[{"evidenceId":"more-1","source":{"title":"World English Bible"},"referenceKey":"GAL.5.13"}]"#
            .utf8)
      }
    }
    let session = StudySession("s")
    await session.load(account)
    await session.loadResult(account)
    XCTAssertEqual(
      session.sources().map(\.evidenceId), ["web-1", "more-1", "note-1", "related-1"])
    XCTAssertEqual(session.sources()[1].label, "World English Bible · Galatians 5:13")
    XCTAssertEqual(session.sources()[2].label, "Saved source")
  }

  func testEndingsAndOmissionsExplainThemselves() throws {
    let failed = try JSONDecoder().decode(
      StudyRun.self, from: Data(StudyFixture.run("r", "failed").utf8))
    XCTAssertEqual(
      failed.ending(hasResult: true),
      "This study could not finish. You can try again. Your previous study is still below.")
    let partial = try JSONDecoder().decode(
      StudyRun.self,
      from: Data(
        StudyFixture.run(
          "r", "complete", extra: #","generation":{"modelAttempts":2,"omittedFindings":1}"#
        ).utf8))
    XCTAssertEqual(
      partial.omission, "One finding was left out because it could not be verified.")
    XCTAssertNil(partial.ending(hasResult: true))
  }
}
