import XCTest

@testable import Marginalia

@MainActor final class StudyQuestionTests: XCTestCase {
  private func row(_ key: String, _ status: String, question: String = "Why?") -> String {
    let answer =
      status == "complete"
      ? #"{"answer":"Because","evidenceCoverage":"partial","evidenceIds":["web-1"]}"# : "null"
    return
      #"{"id":"\#(key)","requestKey":"\#(key)","question":"\#(question)","status":"\#(status)","answer":\#(answer)}"#
  }

  func testAnUnconfirmedQuestionKeepsItsKeyAndWords() async {
    var keys = [String]()
    let account = StudyFixture.account { _, path, args in
      if path == "scriptureStudyFollowUps:list" { return Data("[]".utf8) }
      keys.append(args["requestKey"] as? String ?? "")
      if keys.count == 1 { throw ReaderError.service }
      return Data(#""q""#.utf8)
    }
    let questions = StudyQuestions(run: UUID().uuidString)
    await questions.load(account)
    questions.draft = " Why? "
    await questions.ask(account)
    XCTAssertEqual(questions.draft, " Why? ")
    XCTAssertNotNil(questions.problem)
    await questions.ask(account)
    XCTAssertEqual(keys.count, 2)
    XCTAssertEqual(keys[0], keys[1])
    XCTAssertEqual(questions.draft, "")
    XCTAssertNil(questions.problem)
  }

  func testASavedQuestionSettlesALostReply() async {
    var key = ""
    let account = StudyFixture.account { [self] _, path, args in
      if path == "scriptureStudyFollowUps:list" {
        return Data((key.isEmpty ? "[]" : "[" + row(key, "running") + "]").utf8)
      }
      key = args["requestKey"] as? String ?? ""
      throw ReaderError.service
    }
    let questions = StudyQuestions(run: UUID().uuidString)
    await questions.load(account)
    questions.draft = "Why?"
    await questions.ask(account)
    XCTAssertNil(questions.problem)
    XCTAssertEqual(questions.draft, "")
    XCTAssertNotNil(questions.running)
    XCTAssertFalse(questions.canAsk)
  }

  func testTheDraftSurvivesClosingTheStudy() {
    let run = UUID().uuidString
    StudyQuestions(run: run).draft = "Half a question"
    XCTAssertEqual(StudyQuestions(run: run).draft, "Half a question")
    XCTAssertEqual(StudyQuestions(run: UUID().uuidString).draft, "")
  }

  func testLimitsFollowTheServer() async {
    let account = StudyFixture.account { [self] _, _, _ in
      Data(("[" + (1...12).map { row("\($0)", "complete") }.joined(separator: ",") + "]").utf8)
    }
    let questions = StudyQuestions(run: UUID().uuidString)
    await questions.load(account)
    questions.draft = "One more?"
    XCTAssertTrue(questions.full)
    XCTAssertFalse(questions.canAsk)
  }
}

@MainActor final class WordLookupTests: XCTestCase {
  func testOnlyASingleEnglishWordLeavesTheDevice() async {
    var sent = [String]()
    let account = StudyFixture.account { _, path, args in
      XCTAssertEqual(path, "actions/bible:defineEnglishWord")
      sent.append(args["word"] as? String ?? "")
      return Data(#"{"word":"xyzzyword","entries":[]}"#.utf8)
    }
    let lookup = WordLookup()
    await lookup.define("Licensed words of a whole verse", account)
    XCTAssertNotNil(lookup.definingProblem)
    XCTAssertNil(lookup.meaning)
    await lookup.define(" “Grace,” ", account)
    XCTAssertEqual(sent, [])
    XCTAssertEqual(lookup.localWord, "grace")
    XCTAssertFalse(lookup.localMeanings.isEmpty)
    await lookup.define(" “Xyzzyword,” ", account)
    XCTAssertEqual(sent, ["xyzzyword"])
    XCTAssertNil(lookup.definingProblem)
    XCTAssertEqual(lookup.meaning?.entries, [])
  }

  func testOriginalWordsNeedOneVerseAndExplainTheChosenWord() async {
    var explained: Int?
    let verse = """
      {"reference":"John 3:16","originalId":"JHN.3.16","language":"Greek","edition":"E","words":[{"surface":"ουτως","lemma":"","strongs":["G3779"],"morphology":["ADV"]},{"surface":"γαρ","lemma":"","strongs":[],"morphology":[]}],"entries":[{"id":"G3779","lemma":"οὕτω","transliteration":"hoútō","definition":"so"}],"context":[],"occurrences":[{"id":"G3779","references":["JHN.3.8"],"examples":[{"id":"JHN.3.8","text":"t"}]}],"notices":["N"],"sources":[{"title":"T","url":"https://a.example","license":"Public domain","revision":"r","sourceUrl":"https://b.example","licenseUrl":"https://c.example","attribution":"A"}]}
      """
    let account = StudyFixture.account { _, path, args in
      if path == "actions/bible:originalWords" { return Data(verse.utf8) }
      explained = args["wordIndex"] as? Int
      return Data(#"{"explanation":"It means so.","reference":"John 3:16","wordIndex":0}"#.utf8)
    }
    let lookup = WordLookup()
    await lookup.load("John 3", account)
    XCTAssertNil(lookup.verse)
    XCTAssertEqual(lookup.problem, "Enter one verse, such as John 3:16.")
    await lookup.load("john 3:16", account)
    XCTAssertEqual(lookup.verse?.words.count, 2)
    XCTAssertNil(lookup.word)
    lookup.choose(0)
    XCTAssertEqual(lookup.word.flatMap { lookup.verse?.sound(of: $0) }, "hoútō")
    await lookup.explain(account)
    XCTAssertEqual(explained, 0)
    XCTAssertEqual(lookup.explanation, "It means so.")
    lookup.choose(1)
    XCTAssertEqual(lookup.explanation, "")
  }

  func testAWordStudyOpensOnTheVerseOfItsParagraph() {
    XCTAssertEqual(WordStudy.verse(of: 1, in: StudyFixture.john), "John 3:17")
    let titled = StudyFixture.story(["A title", "3:16 One"])
    XCTAssertEqual(WordStudy.verse(of: 0, in: titled), "John 3:16")
  }
}

@MainActor final class PassageKeepTests: XCTestCase {
  func testKeepNamesOneOriginAndRetriesAfterAFailure() async {
    var calls = [[String: Any]]()
    let account = StudyFixture.account { _, path, args in
      XCTAssertEqual(path, "scriptureKeeps:keep")
      calls.append(args)
      if calls.count == 1 { throw ReaderError.service }
      return Data(#"{"keepId":"k","kept":true}"#.utf8)
    }
    let keep = PassageKeep()
    await keep.keep("ROM.5.8", from: .annotation("note"), account)
    XCTAssertFalse(keep.kept)
    XCTAssertNotNil(keep.problem)
    await keep.keep("ROM.5.8", from: .annotation("note"), account)
    XCTAssertTrue(keep.kept)
    await keep.keep("ROM.5.8", from: .annotation("note"), account)
    XCTAssertEqual(calls.count, 2)
    XCTAssertEqual(calls[1] as? [String: String], ["annotationId": "note", "referenceKey": "ROM.5.8"])
  }
}

@MainActor final class PausedMarginTests: XCTestCase {
  private func account(
    _ status: String, reason: String = "null", enabled: Bool = true, closing: String = "null",
    resumed: @escaping () -> Void = {}
  ) -> AccountReader {
    StudyFixture.account { _, path, _ in
      switch path {
      case "readerBootstrap:get":
        return Data(
          #"{"article":{"annotationStatus":"\#(status)","skipReason":\#(reason)}}"#.utf8)
      case "bible:preferences":
        return Data(
          #"{"enabled":\#(enabled),"translation":"web","scope":"mixed"}"#.utf8)
      case "reflections:getByArticle": return Data(closing.utf8)
      case "bible:resumeAnnotations":
        resumed()
        return Data("null".utf8)
      default: throw ReaderError.service
      }
    }
  }

  func testEachPauseSaysWhy() async {
    let cases: [(AccountReader, PausedMargin.State)] = [
      (account("skipped", reason: #""bible_disabled""#), .paused),
      (account("skipped", reason: #""bible_disabled""#, enabled: false), .bibleOff),
      (account("skipped", reason: #""no_provider""#), .noProvider),
      (account("annotated"), .unfinished),
      (account("annotated", closing: #"{"_id":"x"}"#), .none),
      (account("pending"), .preparing),
    ]
    for (account, state) in cases {
      let margin = PausedMargin()
      await margin.load(StudyFixture.john, account)
      XCTAssertEqual(margin.state, state)
    }
  }

  func testResumeAsksOnceAndThenWaits() async {
    var resumes = 0
    let account = account("skipped", reason: #""bible_disabled""#) { resumes += 1 }
    let margin = PausedMargin()
    await margin.load(StudyFixture.john, account)
    await margin.resume(StudyFixture.john, account)
    await margin.resume(StudyFixture.john, account)
    XCTAssertEqual(resumes, 1)
    XCTAssertEqual(margin.state, .preparing)
  }
}
