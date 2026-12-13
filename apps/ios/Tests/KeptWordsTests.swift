import XCTest

@testable import Marginalia

@MainActor final class KeptWordsTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!
  private var sent = [(path: String, args: [String: Any])]()
  private var replies = [String: String]()

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
    sent = []
    replies = [
      "impressions:getByArticle": "null", "readingActivity:furthestPlace": "null",
      "reflections:getByArticle": "null", "savedArticles:isSaved": "false",
      "lovedArticles:isLoved": "false",
      "readerBootstrap:get":
        #"{"article":{"_id":"article","title":"Tea","content":"First line\nSecond line"},"isBook":false}"#,
    ]
    reader.transport = { [unowned self] kind, path, args in
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"new\"")).utf8)
    }
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try FileManager.default.removeItem(at: folder)
  }

  private func story(_ sync: ReaderSync = ReaderSync(article: "article")) -> Story {
    Story(
      title: "Tea", paragraphs: ["First line", "Second line"], remoteID: "article",
      accountID: "a", sync: sync)
  }

  private func args(_ path: String) -> [[String: Any]] {
    sent.filter { $0.path == path }.map(\.args)
  }

  func testWordsFromTwoPlacesAreJoinedOnceAndNeverLost() {
    XCTAssertEqual(WrittenWords.merged("Mine", since: nil, with: nil), "Mine")
    XCTAssertEqual(WrittenWords.merged("Mine", since: "Mine", with: "Theirs"), "Theirs")
    XCTAssertEqual(WrittenWords.merged("Mine", since: "Old", with: "Old"), "Mine")
    let both = WrittenWords.merged("Mine", since: "Old", with: "Theirs")
    XCTAssertEqual(both, "Theirs\n\nMine")
    XCTAssertEqual(WrittenWords.merged("Mine", since: "Old", with: both), both)
    XCTAssertEqual(WrittenWords.merged("Old and more", since: nil, with: "Old"), "Old and more")
    XCTAssertEqual(WrittenWords.merged("", since: "Old", with: "Theirs"), "Theirs")
    XCTAssertEqual(WrittenWords.merged("", since: "Old", with: "Old"), "")
    XCTAssertEqual(
      WrittenWords.continued("Mine too", since: "Mine", over: both), "Theirs\n\nMine too")
    XCTAssertEqual(WrittenWords.continued("Mine", since: "Mine", over: both), both)
    XCTAssertEqual(WrittenWords.continued("Mine too", since: "Mine", over: "Mine"), "Mine too")
  }

  func testTypingDuringASyncKeepsTheImpressionFromTheWebsite() async throws {
    var item = story()
    item.reflection = "Mine"
    try library.add(item)
    replies["impressions:getByArticle"] = #"{"note":"Theirs"}"#
    reader.transport = { [unowned self] kind, path, args in
      if path == "impressions:save" {
        sent.append((path, args))
        library.stories[0].reflection = "Mine too"
      }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"new\"")).utf8)
    }
    await reader.flush()
    XCTAssertEqual(args("impressions:save").first?["note"] as? String, "Theirs\n\nMine")
    XCTAssertEqual(library.stories[0].reflection, "Theirs\n\nMine too")
  }

  func testAnOfflineAnswerJoinsTheWebsitesAndUsesTheCurrentQuestions() async throws {
    var item = story()
    item.prompts = ReflectionPrompts(
      _id: "stale", strongestPoint: "S", weakestAssumption: "W", credibleCounterview: "C",
      questionForYou: "Q")
    item.response = "Mine"
    try library.add(item)
    replies["reflections:getByArticle"] =
      #"{"_id":"fresh","strongestPoint":"S","weakestAssumption":"W","credibleCounterview":"C","questionForYou":"New","userResponse":"Theirs"}"#
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    let saved = args("reflections:saveResponse")
    XCTAssertEqual(saved.count, 1)
    XCTAssertEqual(saved.first?["reflectionId"] as? String, "fresh")
    XCTAssertEqual(saved.first?["userResponse"] as? String, "Theirs\n\nMine")
    XCTAssertEqual(library.stories[0].response, "Theirs\n\nMine")
    XCTAssertEqual(library.stories[0].prompts?._id, "fresh")
  }

  func testAnAnswerForAMissingQuestionStaysOnThePhone() async throws {
    var item = story()
    item.response = "Mine"
    try library.add(item)
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertTrue(args("reflections:saveResponse").isEmpty)
    XCTAssertEqual(library.stories[0].response, "Mine")
  }

  func testAPlaceOutsideTheArticleIsDropped() throws {
    XCTAssertNil(story().native(9))
    XCTAssertNil(story().native(-1))
    XCTAssertEqual(story().native(1), 1)
    let row = try JSONDecoder().decode(
      AccountAnswer.self,
      from: Data(
        #"{"_id":"t","answerId":"x","mode":"ask","selection":"Gone","paragraphIndex":9,"paragraphEnd":12,"turns":[{"role":"assistant","content":"Yes"}],"keptAt":1}"#
          .utf8))
    let thread = row.thread(in: story())
    XCTAssertNil(thread.paragraph)
    XCTAssertNil(thread.paragraphEnd)
    XCTAssertEqual(thread.transcript, "Yes")
  }

  func testARefusedFollowUpIsKeptBesideTheWebsitesAnswer() async throws {
    var item = story()
    var thread = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    thread.turns = [.answer("Because."), .answer("From the phone.")]
    thread.kept = true
    thread.dirty = true
    thread.remoteID = "t1"
    item.put(thread)
    try library.add(item)
    replies["companionThreads:listByArticle"] =
      #"[{"_id":"t1","answerId":"\#(thread.id)","mode":"ask","selection":"Second line","question":"Why?","paragraphIndex":1,"turns":[{"role":"assistant","content":"Because."},{"role":"assistant","content":"From the web."}],"keptAt":1}]"#
    reader.transport = { [unowned self] kind, path, args in
      if path == "companionThreads:updateTurns" { throw Refusal(reason: "Changed") }
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"t2\"")).utf8)
    }
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    let threads = library.stories[0].threads ?? []
    XCTAssertEqual(threads.map(\.remoteID), ["t1", "t2"])
    XCTAssertTrue(threads[0].transcript.contains("From the web."))
    XCTAssertTrue(threads[1].transcript.contains("From the phone."))
    XCTAssertEqual(args("companionThreads:keep").count, 1)
    XCTAssertNotEqual(args("companionThreads:keep")[0]["answerId"] as? String, thread.id)
    XCTAssertFalse(threads.contains(where: \.dirty))
  }

  func testARemovedOldAnswerDoesNotComeBack() async throws {
    var sync = ReaderSync(article: "article")
    sync.answers = [1: "Old answer"]
    sync.answerIDs = [1: "t1"]
    try library.add(story(sync))
    replies["companionThreads:listByArticle"] =
      #"[{"_id":"t1","answerId":"old","mode":"ask","selection":"Second line","paragraphIndex":1,"turns":[{"role":"assistant","content":"Old answer"}],"keptAt":1}]"#
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(args("companionThreads:remove").first?["threadId"] as? String, "t1")
    XCTAssertTrue((library.stories[0].threads ?? []).isEmpty)
  }

  func testARetriedNoteAdoptsTheOneThatLanded() async throws {
    try library.add(story())
    let attempt = NoteAttempt(seen: ["n0"], plain: "Yes")
    replies["userNotes:listByArticle"] =
      #"[{"_id":"n0","selectedText":"Second line","contentPlain":"Yes","content":"<p>Yes</p>","createdAt":1},{"_id":"n1","selectedText":"Second line","contentPlain":"Yes","content":"<p>Yes</p>","createdAt":2}]"#
    let id = library.stories[0].id
    try await reader.write("Yes", draft: NoteDraft(quote: "Second line"), in: id, after: attempt)
    XCTAssertTrue(sent.isEmpty)
    XCTAssertEqual(library.stories[0].sync?.noteRows?.map(\._id), ["n1"])
    try await reader.write(
      "Yes, and", draft: NoteDraft(quote: "Second line"), in: id, after: attempt)
    XCTAssertEqual(sent.map(\.path), ["userNotes:update"])
    XCTAssertEqual(sent[0].args["noteId"] as? String, "n1")
    try await reader.write("Yes", draft: NoteDraft(quote: "First line"), in: id, after: attempt)
    XCTAssertEqual(sent.last?.path, "userNotes:create")
  }

  func testWebsiteFormattingSurvivesAnEditOnThePhone() {
    let html = [
      "<p>See <a href=\"https://a.com/b_(c)\">the *source*</a> and <u>this</u></p>",
      "<p>Second<br>line with <strong>bold <em>and soft</em></strong></p>",
      "<ul><li><p>one</p><ul><li><p>inner</p></li></ul></li><li><p>two</p></li></ul>",
      "<ol start=\"3\"><li><p>three</p></li><li><p>four</p><p>more</p></li></ol>",
      "<blockquote><p>said</p><p>again</p></blockquote>",
      "<pre><code class=\"language-swift\">let a = 1 &lt; 2\n\n- b *c*</code></pre>",
      "<hr>", "<p>Use <code>a*b*c</code></p>",
    ]
    for block in html.dropFirst() {
      XCTAssertEqual(NoteMarkup.html(NoteMarkup.text(block)), block)
    }
    XCTAssertEqual(
      NoteMarkup.html(NoteMarkup.text("<p><a href=\"https://a.com/?a=1&amp;b=2\">x</a></p>")),
      "<p><a href=\"https://a.com/?a=1&amp;b=2\">x</a></p>")
    let whole = html.joined()
    XCTAssertEqual(NoteMarkup.html(NoteMarkup.text(whole), keeping: whole), whole)
    let edited = NoteMarkup.text(whole).replacingOccurrences(of: "two", with: "**two**")
    XCTAssertEqual(
      NoteMarkup.html(edited, keeping: whole),
      whole.replacingOccurrences(of: "two", with: "<strong>two</strong>"))
    XCTAssertEqual(NoteMarkup.html("One\n\nTwo"), "<p>One</p><p>Two</p>")
    XCTAssertEqual(
      NoteMarkup.html("[x](javascript:alert)"), "<p>[x](javascript:alert)</p>")
    XCTAssertEqual(NoteMarkup.plain("[x](https://a.com) <u>y</u>\n- z"), "x y\n\n- z")
    XCTAssertEqual(NoteMarkup.html("New", keeping: "<p></p>"), "<p>New</p>")
  }

  func testAnsweringAKeptReplyAgainNeverSwapsInTheDeviceModel() {
    var thread = AnswerThread(mode: .ask, selection: "Line", paragraph: 0)
    thread.turns = [.answer("One")]
    XCTAssertTrue(thread.allowsDevice(for: []))
    thread.kept = true
    XCTAssertFalse(thread.allowsDevice(for: []))
    XCTAssertTrue(thread.allowsDevice(for: thread.turns))
    thread.onDevice = true
    XCTAssertTrue(thread.allowsDevice(for: []))
  }
}
