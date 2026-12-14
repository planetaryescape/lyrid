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
    try? FileManager.default.removeItem(at: folder)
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

  func testAKeptAnswerTheWebsiteAlreadyExtendedIsNotCopied() async throws {
    var item = story()
    var thread = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    thread.turns = [.answer("Because.")]
    thread.kept = true
    thread.dirty = true
    item.put(thread)
    try library.add(item)
    replies["companionThreads:listByArticle"] =
      #"[{"_id":"t1","answerId":"\#(thread.id)","mode":"ask","selection":"Second line","question":"Why?","paragraphIndex":1,"turns":[{"role":"assistant","content":"Because."},{"role":"user","content":"And?"},{"role":"assistant","content":"So."}],"keptAt":1}]"#
    await reader.flush()
    XCTAssertTrue(sent.isEmpty)
    try await reader.reconcile(library.stories[0].id, refresh: true)
    XCTAssertEqual(library.stories[0].threads?.map(\.remoteID), ["t1"])
    XCTAssertEqual(library.stories[0].threads?.first?.turns.count, 3)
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
    let attempt = NoteAttempt()
    attempt.record("<p>Yes</p>", seen: ["n0"])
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
    replies["userNotes:getBody"] = "null"
    try await reader.write("Yes", draft: NoteDraft(quote: "First line"), in: id, after: attempt)
    XCTAssertEqual(sent.last?.path, "userNotes:create")
    XCTAssertNotEqual(attempt.key(on: "First line"), attempt.key(on: "Second line"))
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

  func testASpaceTypedDuringASyncStays() {
    XCTAssertEqual(WrittenWords.merged("Mine ", since: "Mine", with: "Mine"), "Mine ")
    XCTAssertEqual(WrittenWords.merged("Mine\n", since: "Mine", with: "Mine"), "Mine\n")
    XCTAssertEqual(WrittenWords.merged("Mine ", since: "Mine", with: "Mine "), "Mine ")
    XCTAssertEqual(WrittenWords.continued("Mine \n", since: "Mine", over: "Mine"), "Mine \n")
  }

  func testASpaceTypedDuringASyncStaysInTheImpression() async throws {
    var sync = ReaderSync(article: "article")
    sync.reflection = "Mine"
    var item = story(sync)
    item.reflection = "Mine "
    try library.add(item)
    replies["impressions:getByArticle"] = #"{"note":"Mine"}"#
    await reader.flush()
    XCTAssertEqual(library.stories[0].reflection, "Mine ")
  }

  func testAConflictThatEndsInASpaceIsJoinedOnce() {
    for space in [" ", "\n", " \n\n"] {
      let saved = WrittenWords.merged("Mine" + space, since: "Old", with: "Theirs" + space)
      XCTAssertEqual(saved, "Theirs\n\nMine")
      XCTAssertEqual(
        WrittenWords.continued("Mine" + space + "too", since: "Mine" + space, over: saved),
        "Theirs\n\nMine" + space + "too")
      XCTAssertEqual(
        WrittenWords.continued("Mine too", since: "Mine" + space, over: "Theirs\n\nMine" + space),
        "Theirs\n\nMine too")
    }
  }

  private static let delicate = [
    #"<p><a href="/read/abc">here</a> end</p>"#,
    #"<p><a href="page.html">here</a> end</p>"#,
    #"<p><a href="https://a.com/b_(c)">here</a> end</p>"#,
    ##"<p><a href="#part">[1]</a> and <a href="https://a.com">a ] b</a> end</p>"##,
    #"<p><a target="_blank" rel="noopener" href="https://a.com/?a=1&amp;b=2">x</a> end</p>"#,
    "<p>2*3*4 end</p>", "<p>**loud** and ~~gone~~ end</p>",
    "<p>snake_case_name and _this_ and __that__ end</p>",
    "<p>the `flag` end</p>", "<p>say &lt;u&gt;x&lt;/u&gt; end</p>",
    #"<p>a \*b\* and C:\dir\ end</p>"#, "<p>[x](https://a.com) end</p>",
    "<p><strong>a</strong><em>b</em> end</p>", "<p><em>a</em><strong>b</strong> end</p>",
    "<p><em><strong>a</strong> b</em> end</p>", "<p><em>a <strong>b</strong></em> end</p>",
    "<p><em>a<strong>b</strong></em> end</p>", "<p><strong>a<em>b</em></strong> end</p>",
    "<p><strong><em>a</em> b</strong> end</p>", "<p>un<em>believ</em>able end</p>",
    "<p><strong>2*3</strong>*4 end</p>", "<p><code>a`b</code> end</p>",
    "<p>- no list end</p>", "<p>1. no list end</p>", "<p># no heading end</p>",
    "<p>&gt; no quote end</p>", "<p>• no list end</p>", "<p>one<br>- two<br>3) end</p>",
    "<ul><li><p>2*3*4</p></li><li><p>- inner end</p></li></ul>",
    "<blockquote><p># said end</p></blockquote>", "<h3>2*3*4 end</h3>",
    "<pre><code>```\na\n```\nend</code></pre>",
  ]

  func testEditingABlockKeepsItsOwnFormatting() {
    for html in Self.delicate {
      let text = NoteMarkup.text(html)
      XCTAssertEqual(NoteMarkup.html(text, keeping: html), html)
      let edited = text.replacingOccurrences(of: "end", with: "END")
      XCTAssertEqual(
        NoteMarkup.html(edited, keeping: html),
        html.replacingOccurrences(of: "end", with: "END"), text)
    }
  }

  func testAnEscapedMarkIsShownAsItWasWritten() {
    let html = "<p># 2*3*4 and `flag` and [x](https://a.com)</p>"
    XCTAssertEqual(
      String(AnswerText.inline(NoteMarkup.text(html)).characters),
      "# 2*3*4 and `flag` and [x](https://a.com)")
    XCTAssertEqual(NoteMarkup.plain(html: html), "# 2*3*4 and `flag` and [x](https://a.com)")
  }

  func testEditsInTwoPlacesLeaveEverythingBetweenThemAlone() {
    let between = [
      #"<h2 id="a">Middle</h2>"#, "\n", #"<p class="wide">2*3*4</p>"#, "<p></p>",
      "<table><tbody><tr><td>one</td><td>two</td></tr></tbody></table>",
      "<p>a<br><br>b</p>", "<pre><code>x\n\n\ny</code></pre>",
      "<ul><li><p>a</p></li><li></li></ul>",
    ].joined()
    let html = "<p>first</p>" + between + "<p>last</p>"
    let text = NoteMarkup.text(html)
    XCTAssertEqual(NoteMarkup.html(text, keeping: html), html)
    XCTAssertEqual(
      NoteMarkup.html("**first**" + text.dropFirst(5) + "!", keeping: html),
      "<p><strong>first</strong></p>" + between + "<p>last!</p>")
    let code = text.replacingOccurrences(of: "x\n\n\ny", with: "x\n\ny")
    XCTAssertEqual(
      NoteMarkup.html(code, keeping: html),
      html.replacingOccurrences(of: "x\n\n\ny", with: "x\n\ny"))
  }

  func testAConversationOverTheLimitIsContinuedAndNothingElseWaits() async throws {
    var item = story()
    var long = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    long.turns = [.answer("0")]
    for number in 1...35 { long.turns += [.reader("Q\(number)"), .answer("A\(number)")] }
    long.kept = true
    long.dirty = true
    item.put(long)
    item.favorite = true
    try library.add(item)
    reader.transport = { [unowned self] kind, path, args in
      if path.hasPrefix("companionThreads:"), kind == "mutation" {
        let turns = args["turns"] as? [[String: Any]] ?? []
        guard turns.count <= 64 else { throw ReaderError.service }
        sent.append((path, args))
        return Data("\"t\(sent.count)\"".utf8)
      }
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"new\"")).utf8)
    }
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(args("lovedArticles:love").count, 1)
    let saved = args("companionThreads:keep")
    XCTAssertEqual(saved.count, 2)
    let words = saved.flatMap { part in
      [part["question"] as? String ?? ""]
        + (part["turns"] as? [[String: Any]] ?? []).compactMap { $0["content"] as? String }
    }
    XCTAssertEqual(words, ["Why?"] + long.turns.map(\.content))
    XCTAssertEqual(library.stories[0].threads?.count, 2)
    XCTAssertFalse(library.stories[0].keptThreads.contains(where: \.dirty))
  }

  func testARefusedConversationStopsNothingElseAndStaysOnThePhone() async throws {
    var item = story()
    for name in ["bad", "good"] {
      var thread = AnswerThread(mode: .ask, selection: "Second line", question: name, paragraph: 1)
      thread.turns = [.answer(name)]
      thread.kept = true
      thread.dirty = true
      item.put(thread)
    }
    item.threads?[0].remoteID = "gone"
    item.favorite = true
    try library.add(item)
    reader.transport = { [unowned self] kind, path, args in
      if args["question"] as? String == "bad" { throw ReaderError.service }
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"new\"")).utf8)
    }
    await reader.flush()
    XCTAssertEqual(args("companionThreads:keep").map { $0["question"] as? String }, ["good"])
    XCTAssertEqual(args("lovedArticles:love").count, 1)
    XCTAssertEqual(library.stories[0].threads?.map(\.transcript), ["bad", "good"])
    XCTAssertEqual(library.stories[0].threads?.map(\.refused), [true, nil])
    XCTAssertEqual(library.stories[0].sync?.pending(library.stories[0]), false)
    reader.scheduled?.cancel()
    sent = []
    reader.transport = { [unowned self] kind, path, args in
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"new\"")).utf8)
    }
    try await reader.reconcile(library.stories[0].id, refresh: true)
    XCTAssertEqual(args("companionThreads:keep").map { $0["question"] as? String }, ["bad"])
  }

  private let remark = Annotation(
    id: "n9", type: "fallacy", fallacyName: "straw man", anchorText: "Second", content: "Not so.",
    paragraph: 1)

  func testAMarginNoteKeptOfflineReachesTheAccountOnce() async throws {
    var item = story()
    item.remarks = [remark]
    XCTAssertFalse(item.keeps(remark))
    item.put(remark.copy)
    XCTAssertTrue(item.keeps(remark))
    XCTAssertTrue(item.threads(beside: 1).isEmpty)
    XCTAssertEqual(item.keptThreads.map(\.label), ["Fallacy · straw man"])
    try library.add(item)
    reader.transport = { _, _, _ in throw ReaderError.unreachable }
    await reader.flush()
    XCTAssertTrue(library.stories[0].keptThreads.contains(where: \.dirty))
    reader.scheduled?.cancel()
    reader.transport = { [unowned self] kind, path, args in
      if kind != "query" { sent.append((path, args)) }
      return Data((replies[path] ?? (kind == "query" ? "[]" : "\"kept-note\"")).utf8)
    }
    await reader.flush()
    await reader.flush()
    XCTAssertTrue(args("companionThreads:keep").isEmpty)
    let kept = args("companionThreads:keepAnnotation")
    XCTAssertEqual(kept.count, 1)
    XCTAssertEqual(kept.first?["annotationId"] as? String, "n9")
    XCTAssertEqual(kept.first?["paragraphIndex"] as? Int, 1)
    let copy = kept.first?["copy"] as? [String: Any]
    XCTAssertEqual(copy?["articleId"] as? String, item.sync?.article)
    XCTAssertEqual(copy?["type"] as? String, remark.type)
    XCTAssertEqual(copy?["fallacyName"] as? String, remark.fallacyName)
    XCTAssertEqual(copy?["selection"] as? String, remark.anchorText)
    XCTAssertEqual(copy?["content"] as? String, remark.content)
    XCTAssertEqual(library.stories[0].threads?.map(\.remoteID), ["kept-note"])
    XCTAssertFalse(library.stories[0].keptThreads.contains(where: \.dirty))
  }

  func testAFollowUpOnAKeptMarginNoteIsSentWithIt() async throws {
    var item = story()
    var copy = remark.copy
    copy.turns += [.reader("Why?"), .answer("Because.")]
    item.remarks = [remark]
    item.put(copy)
    XCTAssertEqual(item.threads(beside: 1), [copy])
    XCTAssertNil(item.remark(copiedBy: copy))
    try library.add(item)
    await reader.flush()
    XCTAssertEqual(
      sent.map(\.path), ["companionThreads:keepAnnotation", "companionThreads:updateTurns"])
    XCTAssertEqual(args("companionThreads:updateTurns")[0]["threadId"] as? String, "new")
    XCTAssertEqual(
      (args("companionThreads:updateTurns")[0]["turns"] as? [[String: Any]])?.count, 3)
  }

  func testAKeptMarginNoteFromTheWebsiteHasItsNameAndShowsOnce() async throws {
    try library.add(story())
    replies["annotations:listByArticle"] = """
      [{"_id":"n9","type":"crux","anchorText":"Second","content":"Not so.","viewed":true}]
      """
    replies["companionThreads:listByArticle"] = """
      [{"_id":"t1","answerId":"annotation:n9","mode":"explain","selection":"Second",
      "paragraphIndex":1,"annotation":{"id":"n9","type":"crux"},"keptAt":1,
      "turns":[{"role":"assistant","content":"Not so."}]}]
      """
    try await reader.reconcile(library.stories[0].id, refresh: true)
    var held = library.stories[0]
    let thread = try XCTUnwrap(held.threads?.first)
    XCTAssertEqual([thread.source, thread.label], ["Marginalia’s note", "Crux"])
    XCTAssertTrue(held.threads(beside: 1).isEmpty)
    XCTAssertEqual(held.remark(copiedBy: thread)?.id, "n9")
    held.remarks = nil
    XCTAssertEqual(held.threads(beside: 1).map(\.remoteID), ["t1"])
  }

  private func note(_ content: String, _ plain: String, id: String = "n1") -> AccountNote {
    AccountNote(_id: id, selectedText: "Second line", contentPlain: plain, content: content)
  }

  func testAPhoneSaveJoinsANewerWebsiteEdit() async throws {
    try library.add(story())
    let id = library.stories[0].id
    let old = note("<p>One</p><p>Two</p><p>Three</p>", "One\n\nTwo\n\nThree")
    replies["userNotes:getBody"] =
      #"{"content":"<p>One, web</p><p>Two</p><p>Three</p>","contentPlain":"One, web\n\nTwo\n\nThree"}"#
    try await reader.write("One\n\nTwo\n\nThree, phone", draft: NoteDraft(note: old), in: id)
    let saved = args("userNotes:update")
    XCTAssertEqual(
      saved.last?["content"] as? String, "<p>One, web</p><p>Two</p><p>Three, phone</p>")
    XCTAssertEqual(
      saved.last?["contentPlain"] as? String, "One, web\n\nTwo\n\nThree, phone")
    try await reader.write("One, phone\n\nTwo\n\nThree", draft: NoteDraft(note: old), in: id)
    XCTAssertEqual(
      args("userNotes:update").last?["content"] as? String,
      "<p>One, web</p><p>One, phone</p><p>Two</p><p>Three</p>")
  }

  func testEditsFromBothSidesAreJoinedBlockByBlock() {
    func joined(_ base: String, _ phone: String, _ site: String) -> String {
      func html(_ text: String) -> String {
        text.split(separator: " ").map { "<p>\($0)</p>" }.joined()
      }
      let merged = NoteMarkup.merged(html(phone), since: html(base), with: html(site))
      return merged.replacingOccurrences(of: "</p><p>", with: " ")
        .replacingOccurrences(of: "</p>", with: "").replacingOccurrences(of: "<p>", with: "")
    }
    XCTAssertEqual(joined("a b", "a1 b", "a b2 c"), "a1 b2 c")
    XCTAssertEqual(joined("a b c", "a c", "a b c d"), "a c d")
    XCTAssertEqual(joined("a b c", "a c", "a b2 c"), "a b2 c")
    XCTAssertEqual(joined("a b c", "a b1 c", "a c"), "a b1 c")
    XCTAssertEqual(joined("a", "a x", "a y"), "a y x")
    XCTAssertEqual(joined("a", "a x", "a x"), "a x")
    XCTAssertEqual(joined("a", "a1", "a2"), "a2 a1")
    XCTAssertEqual(joined("a b", "a1 b", "x a2 b"), "x a1 a2 b")
    XCTAssertEqual(joined("a b c", "", "a b c2"), "c2")
    XCTAssertEqual(joined("", "x", "y"), "y x")
  }

  func testEverySaveThatFailedIsRememberedForANewNote() async throws {
    try library.add(story())
    let id = library.stories[0].id
    let draft = NoteDraft(quote: "Second line")
    let attempt = NoteAttempt()
    var arrived = [String]()
    reader.transport = { [unowned self] kind, path, args in
      if path == "userNotes:listByArticle" {
        return try JSONEncoder().encode(
          arrived.map { note($0, NoteMarkup.plain(html: $0), id: "n1") })
      }
      if path == "userNotes:create" {
        sent.append((path, args))
        if sent.count == 2 { arrived = [args["content"] as? String ?? ""] }
        throw ReaderError.service
      }
      sent.append((path, args))
      return Data("null".utf8)
    }
    for words in ["Yes", "Yes, and"] {
      do {
        try await reader.write(words, draft: draft, in: id, after: attempt)
        XCTFail("The save must fail")
      } catch {}
    }
    try await reader.write("Yes, and more", draft: draft, in: id, after: attempt)
    XCTAssertEqual(sent.map(\.path), ["userNotes:create", "userNotes:create", "userNotes:update"])
    XCTAssertEqual(sent.last?.args["noteId"] as? String, "n1")
    XCTAssertEqual(sent.last?.args["content"] as? String, "<p>Yes, and more</p>")
    XCTAssertEqual(library.stories[0].sync?.noteRows?.map(\._id), ["n1"])
  }

  func testAnUnfinishedNoteSurvivesARestart() async throws {
    try library.add(story())
    let draft = NoteDraft(quote: "Second line")
    let attempt = NoteAttempt()
    attempt.record("<p>Yes</p>", seen: ["n0"])
    library.stories[0].keep("Yes, and", for: draft, after: attempt.record)
    library.save()
    let reopened = Library(directory: folder)
    reopened.activate("a")
    let kept = try XCTUnwrap(reopened.stories.first?.resuming(draft))
    XCTAssertEqual(kept.words, "Yes, and")
    XCTAssertEqual(kept.quote, "Second line")
    let again = NoteAttempt(kept.attempt)
    XCTAssertEqual(again.key(on: "Second line"), attempt.key(on: "Second line"))
    XCTAssertEqual(again.sent.map(\.content), ["<p>Yes</p>"])
    library.stories[0].finish(draft)
    XCTAssertNil(library.stories[0].drafts)
  }

  func testANoteIsOnDiskBeforeItsFirstSaveLeaves() async throws {
    try library.add(story())
    let draft = NoteDraft(quote: "Second line")
    let attempt = NoteAttempt()
    var held = [String]()
    attempt.saving = { [unowned self] in
      library.stories[0].keep("Yes", for: draft, after: attempt.record)
      library.save()
    }
    reader.transport = { [unowned self] _, path, _ in
      guard path == "userNotes:create" else { return Data("[]".utf8) }
      let reopened = Library(directory: folder)
      reopened.activate("a")
      held = reopened.stories.first?.resuming(draft)?.attempt.sent.map(\.content) ?? []
      throw ReaderError.service
    }
    try? await reader.write("Yes", draft: draft, in: library.stories[0].id, after: attempt)
    XCTAssertEqual(held, ["<p>Yes</p>"])
  }

  func testAPassageThatOnlyStartsLikeThisEditionIsNotKept() {
    var passage = story()
    passage.scripture = Scripture(reference: "John 1", displayVersionId: 1)
    let quote = "First line\nLicensed wording"
    passage.keep("Mine", for: NoteDraft(quote: quote), after: NoteAttempt.Record())
    XCTAssertEqual(passage.unfinished.map(\.draft.quote), [""])
    var sync = ReaderSync(article: "article")
    sync.noteRows = [AccountNote(_id: "n", selectedText: quote, contentPlain: "Mine")]
    passage.sync = sync
    XCTAssertEqual(passage.holdingOnlyItsOwnWords().sync?.noteRows?.map(\.selectedText), [""])
    passage.keep("Both", for: NoteDraft(quote: "First line\nSecond line"), after: .init())
    XCTAssertTrue(passage.unfinished.contains { $0.draft.quote == "First line\nSecond line" })
  }

  func testAnUnfinishedNoteNeverKeepsLicensedWording() {
    var passage = story()
    passage.scripture = Scripture(reference: "John 1", displayVersionId: 1)
    passage.keep(
      "Mine", for: NoteDraft(quote: "Licensed wording"), after: NoteAttempt.Record())
    XCTAssertEqual(passage.unfinished.map(\.draft.quote), [""])
    XCTAssertEqual(passage.resuming(NoteDraft(quote: "Licensed wording"))?.words, "Mine")
    let saved = String(
      decoding: (try? JSONEncoder().encode(passage.drafts)) ?? Data(), as: UTF8.self)
    XCTAssertFalse(saved.contains("Licensed"))
  }

  func testALateFirstSaveIsUpdatedInsteadOfDuplicated() async throws {
    try library.add(story())
    let attempt = NoteAttempt()
    var kept = [String: String]()
    var fails = true
    reader.transport = { [unowned self] kind, path, args in
      switch path {
      case "userNotes:listByArticle": return Data("[]".utf8)
      case "userNotes:getBody":
        return try JSONSerialization.data(withJSONObject: ["content": kept.values.first ?? ""])
      case "userNotes:create":
        let key = args["clientKey"] as? String ?? UUID().uuidString
        kept[key] = kept[key] ?? args["content"] as? String
        if fails { throw ReaderError.service }
        return Data("\"n1\"".utf8)
      default:
        sent.append((path, args))
        return Data("null".utf8)
      }
    }
    let draft = NoteDraft(quote: "Second line")
    let id = library.stories[0].id
    do {
      try await reader.write("Yes", draft: draft, in: id, after: attempt)
      XCTFail("The save must fail")
    } catch {}
    fails = false
    try await reader.write("Yes, and more", draft: draft, in: id, after: attempt)
    XCTAssertEqual(kept.count, 1)
    XCTAssertEqual(sent.map(\.path), ["userNotes:update"])
    XCTAssertEqual(sent.last?.args["noteId"] as? String, "n1")
    XCTAssertEqual(sent.last?.args["content"] as? String, "<p>Yes, and more</p>")
  }

  func testAnEditThatArrivedIsNotJoinedToItself() async throws {
    try library.add(story())
    let id = library.stories[0].id
    let old = note("<p>One</p><p>Two</p>", "One\n\nTwo")
    let attempt = NoteAttempt()
    var current = "<p>One</p><p>Two, web</p>"
    var fails = true
    reader.transport = { [unowned self] kind, path, args in
      if path == "userNotes:getBody" {
        return try JSONSerialization.data(withJSONObject: ["content": current])
      }
      sent.append((path, args))
      current = args["content"] as? String ?? ""
      if fails { throw ReaderError.service }
      return Data("null".utf8)
    }
    do {
      try await reader.write(
        "One, phone\n\nTwo", draft: NoteDraft(note: old), in: id, after: attempt)
      XCTFail("The save must fail")
    } catch {}
    XCTAssertEqual(current, "<p>One, phone</p><p>Two, web</p>")
    fails = false
    try await reader.write(
      "One, phone again\n\nTwo", draft: NoteDraft(note: old), in: id, after: attempt)
    XCTAssertEqual(current, "<p>One, phone again</p><p>Two, web</p>")
  }

  func testAnEditOfANoteDeletedOnTheWebsiteIsKeptAsANewNote() async throws {
    var sync = ReaderSync(article: "article")
    var old = note("<p>One</p>", "One")
    old.annotationId = "remark"
    sync.noteRows = [old]
    try library.add(story(sync))
    replies["userNotes:getBody"] = "null"
    try await reader.write(
      "One, phone", draft: NoteDraft(note: old), in: library.stories[0].id)
    XCTAssertEqual(sent.map(\.path), ["userNotes:create"])
    XCTAssertEqual(sent[0].args["selectedText"] as? String, "Second line")
    XCTAssertEqual(sent[0].args["annotationId"] as? String, "remark")
    XCTAssertEqual(library.stories[0].sync?.noteRows?.map(\._id), ["new"])
  }

  func testAContinuedConversationGrowsInPlaceAndIsNeverSavedTwice() async throws {
    func turns(_ count: Int) -> [AnswerThread.Turn] {
      [.answer("0")] + (1...count).flatMap { [.reader("Q\($0)"), .answer("A\($0)")] }
    }
    var long = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    long.turns = turns(70)
    long.kept = true
    long.dirty = true
    let parts = long.split()
    XCTAssertEqual(parts.map(\.turns.count), [63, 63, 13])
    XCTAssertEqual(parts.map(\.question), ["Why?", "Q32", "Q64"])
    XCTAssertEqual(Set(parts.map(\.id)).count, 3)
    XCTAssertEqual(long.split().map(\.id), parts.map(\.id))
    long.turns = turns(71)
    XCTAssertEqual(long.split().map(\.id), parts.map(\.id))

    var item = story()
    item.threads = parts.map { part in
      var part = part
      part.dirty = false
      part.remoteID = "r" + part.id
      return part
    }
    item.threads?[0] = long
    item.threads?[0].remoteID = "r" + long.id
    try library.add(item)
    let rows = parts.map { part in
      [
        "_id": "r" + part.id, "answerId": part.id, "mode": "ask", "selection": part.selection,
        "question": part.question ?? "", "paragraphIndex": 1, "keptAt": 1,
        "turns": part.turns.map(\.fields),
      ] as [String: Any]
    }
    replies["companionThreads:listByArticle"] = String(
      decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self)
    await reader.flush()
    XCTAssertEqual(sent.map(\.path), ["companionThreads:updateTurns"])
    XCTAssertEqual(sent[0].args["threadId"] as? String, "r" + parts[2].id)
    XCTAssertEqual((sent[0].args["turns"] as? [Any])?.count, 15)
    XCTAssertEqual(library.stories[0].threads?.map(\.turns.count), [63, 63, 15])
  }

  func testAConversationTooLargeInBytesIsContinued() {
    var long = AnswerThread(mode: .article)
    let wide = String(repeating: "é\"", count: 40_000)
    long.turns = [.answer(wide), .reader("Q1"), .answer(wide), .reader("Q2"), .answer(wide)]
    let parts = long.split()
    XCTAssertEqual(parts.map(\.turns.count), [1, 1, 1])
    XCTAssertEqual(parts.map(\.question), [nil, "Q1", "Q2"])
    XCTAssertEqual(AnswerThread(mode: .ask, turns: [.answer("One")]).split().count, 1)
  }

  func testAnOldConversationOverTheLimitKeepsItsTurnsAndTheFollowUp() async throws {
    var long = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    long.turns = (0..<35).flatMap { [.answer("A\($0)"), .reader("Q\($0)")] } + [.answer("End")]
    long.kept = true
    long.remoteID = "t1"
    let row: [String: Any] = [
      "_id": "t1", "answerId": long.id, "mode": "ask", "selection": long.selection,
      "question": "Why?", "paragraphIndex": 1, "keptAt": 1, "turns": long.turns.map(\.fields),
    ]
    replies["companionThreads:listByArticle"] = String(
      decoding: try JSONSerialization.data(withJSONObject: [row]), as: UTF8.self)
    long.turns += [.reader("And now?"), .answer("Now this.")]
    long.dirty = true
    var item = story()
    item.put(long)
    try library.add(item)
    await reader.flush()
    XCTAssertEqual(sent.map(\.path), ["companionThreads:keep"])
    XCTAssertEqual(sent[0].args["question"] as? String, "And now?")
    XCTAssertEqual(library.stories[0].threads?.map(\.turns.count), [71, 1])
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
