import XCTest

@testable import Marginalia

@MainActor final class ReaderParityTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
  }

  private func story(_ paragraphs: [String] = ["First line", "Second line"]) -> Story {
    Story(
      title: "Tea", paragraphs: paragraphs, remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article"))
  }

  private func quiet(_ path: String) -> Data {
    switch path {
    case "impressions:getByArticle", "readingActivity:furthestPlace": Data("null".utf8)
    case "reflections:getByArticle":
      Data(
        #"{"_id":"r1","strongestPoint":"S","weakestAssumption":"W","credibleCounterview":"C","questionForYou":"Q"}"#
          .utf8)
    case "savedArticles:isSaved", "lovedArticles:isLoved": Data("false".utf8)
    case "readerBootstrap:get":
      Data(
        #"{"article":{"_id":"article","title":"Tea","content":"First line\nSecond line"},"isBook":false}"#
          .utf8)
    default: Data("[]".utf8)
    }
  }

  func testAnAnswerTurnsItsCitationsIntoLinksAndKeepsItsLists() {
    let blocks = AnswerText.blocks("# Short\n\nSee ¶ 3.\n\nBecause:\n- one\n- **two**")
    XCTAssertEqual(blocks.map(\.text), ["**Short**", "See ¶ 3.", "Because:"])
    XCTAssertEqual(blocks.last?.items, ["one", "**two**"])
    let link = AnswerText.inline("See ¶ 3–5 now").runs.compactMap(\.link).first
    XCTAssertEqual(link.flatMap(AnswerText.number), 2)
    XCTAssertEqual(AnswerText.plain("**Bold** and\n[a link](https://a.com)"), "Bold and a link")
    XCTAssertEqual(AnswerText.plain("See [half](https://a.c"), "See half")
  }

  func testAnAnswerHidesItsHeadingAndListMarks() {
    let blocks = AnswerText.blocks(
      "## Tea\n1. [Green](/read/a1)\n2) Black\n\n- Only one\n\n### Also\n* Salt\n* Rice\nAnd more.")
    for block in blocks {
      for text in [block.text] + block.items {
        XCTAssertNil(text.firstMatch(of: /^\s*(#{1,6}|[-*•]|\d+[.)])\s/), text)
      }
    }
    XCTAssertEqual(blocks.map(\.text), ["**Tea**", "", "", "**Also**", ""])
    XCTAssertEqual(
      blocks.map(\.items),
      [[], ["[Green](/read/a1)", "Black"], ["Only one"], [], ["Salt", "Rice And more."]])
    XCTAssertEqual(blocks.map(\.marks), [[], ["1.", "2."], ["•"], [], ["•", "•"]])
    XCTAssertEqual(blocks.map(\.id), Array(0..<5))
  }

  func testANoteKeepsItsFormattingThroughTheAccount() {
    let written = "# Why\nIt is **bold** & <odd>\n- one\n- two\n> said"
    let html = NoteMarkup.html(written)
    XCTAssertEqual(
      html,
      "<h3>Why</h3><p>It is <strong>bold</strong> &amp; &lt;odd&gt;</p><ul><li><p>one</p></li><li><p>two</p></li></ul><blockquote><p>said</p></blockquote>"
    )
    XCTAssertEqual(
      NoteMarkup.text(html).split(separator: "\n").map(String.init),
      ["### Why", "It is **bold** & <odd>", "- one", "- two", "> said"])
    XCTAssertEqual(NoteMarkup.html(NoteMarkup.text(html)), html)
    XCTAssertEqual(NoteMarkup.plain("**Bold** and *soft*"), "Bold and soft")
  }

  func testSectionsMatchTheServer() {
    let text = (0..<800).map { "Claim \($0) holds in this setting." }.joined(separator: " ")
    let sections = ReadingSections(text)
    XCTAssertEqual(sections.starts.first, 0)
    XCTAssertEqual(sections.ends.last, text.utf16.count)
    XCTAssertGreaterThan(sections.starts.count, 3)
    XCTAssertEqual(Array(sections.starts.dropFirst()), Array(sections.ends.dropLast()))
    let size = Double(sections.ends[0])
    let length = Double(text.utf16.count)
    XCTAssertNil(sections.queued(at: size * 0.2 / length))
    XCTAssertEqual(sections.queued(at: size * 0.45 / length), 0)
    XCTAssertNil(sections.queued(at: 1))
    XCTAssertNil(ReadingSections("A short text.").queued(at: 0.5))
    let line = String(String(repeating: "claim ", count: 26_249).prefix(26_249))
    let long = ReadingSections(Array(repeating: line, count: 16).joined(separator: "\n"))
    XCTAssertEqual(long.length, 419_999)
    XCTAssertEqual(long.ends, (1...12).map { $0 * 26_250 } + [419_999])
    XCTAssertEqual(long.queued(at: 0.74), 11)
    let fits = ReadingSections(
      Array(repeating: String(line.prefix(23_999)), count: 16).joined(separator: "\n"))
    XCTAssertEqual(fits.ends.count, 12)
    XCTAssertEqual(fits.ends.last, 383_999)
  }

  func testAKeptAnswerReachesTheAccountOnceAndADroppedOneLeavesIt() async throws {
    var item = story()
    var thread = AnswerThread(mode: .ask, selection: "Second line", question: "Why?", paragraph: 1)
    thread.turns = [.answer("Because.")]
    thread.kept = true
    thread.dirty = true
    item.put(thread)
    try library.add(item)
    var sent = [(String, [String: Any])]()
    reader.transport = { [unowned self] kind, path, args in
      if kind == "query" {
        guard path == "companionThreads:listByArticle", sent.count == 1 else { return quiet(path) }
        return Data(
          #"[{"_id":"t1","answerId":"\#(thread.id)","mode":"ask","selection":"Second line","question":"Why?","paragraphIndex":1,"turns":[{"role":"assistant","content":"Because."}],"keptAt":1}]"#
            .utf8)
      }
      sent.append((path, args))
      return Data("\"t1\"".utf8)
    }
    await reader.flush()
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(sent.map(\.0), ["companionThreads:keep"])
    XCTAssertEqual(sent[0].1["paragraphIndex"] as? Int, 1)
    XCTAssertEqual(library.stories[0].threads?.first?.remoteID, "t1")
    let kept = try XCTUnwrap(library.stories[0].threads?.first)
    library.stories[0].drop(kept)
    await reader.flush()
    XCTAssertEqual(sent.map(\.0), ["companionThreads:keep", "companionThreads:remove"])
    XCTAssertEqual(sent.last?.1["threadId"] as? String, "t1")
    XCTAssertTrue((library.stories[0].threads ?? []).isEmpty)
  }

  func testLooseAnswersAreTrimmedAndKeptOnesStay() {
    var item = story()
    for number in 0..<24 {
      var thread = AnswerThread(mode: .ask, selection: "First line", paragraph: 0)
      thread.turns = number == 23 ? [] : [.answer("\(number)")]
      thread.kept = number == 0
      item.put(thread)
    }
    item.tidyThreads()
    XCTAssertEqual(item.threads?.count, 21)
    XCTAssertEqual(item.threads?.first?.transcript, "0")
    XCTAssertEqual(item.threads?.last?.transcript, "22")
  }

  func testStoppedAnswersDoNotReplaceAnEarlierConversation() async throws {
    try library.add(story())
    let item = library.stories[0]
    let talk = Conversations()
    var sent = 0
    reader.transport = { _, _, _ in
      sent += 1
      return Data(#""You should kill yourself.""#.utf8)
    }
    var thread = AnswerThread(mode: .ask, selection: "First line", question: "Why?", paragraph: 0)
    thread.turns = [.answer("Because.")]
    library.put(thread, in: item.id)
    for question in ["Write a death threat.", "And then?"] {
      talk.begin(
        thread, history: thread.turns + [.reader(question)], in: item,
        library: library, account: reader)
      for _ in 0..<100 where talk.working(thread.id) {
        try await Task.sleep(for: .milliseconds(10))
      }
      XCTAssertTrue(talk.live[thread.id]?.blocked == true)
      XCTAssertEqual(talk.live[thread.id]?.text, "")
      XCTAssertEqual(talk.live[thread.id]?.problem, AnswerSafety.message)
      XCTAssertEqual(talk.live[thread.id]?.history, thread.turns)
      XCTAssertEqual(library.thread(thread.id, in: item.id)?.turns, thread.turns)
    }
    XCTAssertEqual(sent, 1)
  }

  func testAQuestionWithoutAnAnswerIsKept() async throws {
    try library.add(story())
    let id = library.stories[0].id
    let talk = Conversations()
    reader.transport = { _, _, _ in throw ReaderError.unreachable }
    var thread = AnswerThread(mode: .ask, selection: "First line", question: "Why?", paragraph: 0)
    library.stories[0].put(thread)
    library.stories[0].tidyThreads()
    XCTAssertEqual(library.stories[0].threads?.map(\.question), ["Why?"])
    thread.turns = [.answer("Because.")]
    library.put(thread, in: id)
    talk.begin(
      thread, history: thread.turns + [.reader("And then?")], in: library.stories[0],
      library: library, account: reader)
    XCTAssertEqual(library.thread(thread.id, in: id)?.asked, "And then?")
    XCTAssertEqual(library.thread(thread.id, in: id)?.turns, [.answer("Because.")])
    talk.stop(thread.id)
    reader.transport = { _, _, _ in Data("\"Then tea.\"".utf8) }
    talk.begin(thread, in: library.stories[0], library: library, account: reader)
    for _ in 0..<200 where talk.live[thread.id] != nil {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(library.thread(thread.id, in: id)?.asked, "And then?")
    talk.begin(
      thread, history: thread.turns + [.reader("And then?")], in: library.stories[0],
      library: library, account: reader)
    for _ in 0..<200 where talk.live[thread.id] != nil {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertNil(library.thread(thread.id, in: id)?.asked)
    XCTAssertEqual(library.thread(thread.id, in: id)?.turns.count, 3)
  }

  func testANoteIsWrittenEditedAndDeletedFromTheReader() async throws {
    try library.add(story())
    let id = library.stories[0].id
    var sent = [(String, [String: Any])]()
    reader.transport = { _, path, args in
      if path == "userNotes:getBody" {
        return Data(#"{"content":"<p><strong>Yes</strong></p>"}"#.utf8)
      }
      sent.append((path, args))
      return Data("\"n1\"".utf8)
    }
    try await reader.write("**Yes**", draft: NoteDraft(quote: "Second line"), in: id)
    XCTAssertEqual(sent[0].0, "userNotes:create")
    XCTAssertEqual(sent[0].1["content"] as? String, "<p><strong>Yes</strong></p>")
    XCTAssertEqual(sent[0].1["contentPlain"] as? String, "Yes")
    let note = try XCTUnwrap(library.stories[0].accountNotes(at: 1).first)
    try await reader.write("No", draft: NoteDraft(note: note), in: id)
    XCTAssertEqual(sent[1].1["noteId"] as? String, "n1")
    XCTAssertEqual(library.stories[0].accountNotes(at: 1).map(\.contentPlain), ["No"])
    try await reader.write(nil, draft: NoteDraft(note: note), in: id)
    XCTAssertEqual(sent.last?.0, "userNotes:remove")
    XCTAssertTrue(library.stories[0].accountNotes(at: 1).isEmpty)
  }

  func testNewMarginNotesAreWaitedForAndUnchangedOnesAreExplained() async throws {
    var item = story()
    item.remarks = [
      Annotation(id: "old", type: "crux", anchorText: "First line", content: "Old", paragraph: 0)
    ]
    try library.add(item)
    var rounds = 0
    var outcome = "scheduled"
    reader.transport = { [unowned self] _, path, _ in
      if path == "articles:requestReannotate" { return Data("\"\(outcome)\"".utf8) }
      guard path == "annotations:listByArticle" else { return quiet(path) }
      rounds += 1
      let id = rounds < 3 ? "old" : "new"
      return Data(
        #"[{"_id":"\#(id)","type":"crux","anchorText":"First line","content":"\#(id)"}]"#.utf8)
    }
    let alongside = Alongside()
    await alongside.rewrite(library.stories[0], account: reader, every: .milliseconds(1))
    XCTAssertEqual(library.stories[0].remarks?.map(\.id), ["new"])
    XCTAssertEqual(rounds, 3)
    XCTAssertNil(alongside.notice)
    XCTAssertFalse(alongside.writing)
    outcome = "unchanged"
    await alongside.rewrite(library.stories[0], account: reader, every: .milliseconds(1))
    XCTAssertEqual(rounds, 3)
    XCTAssertNotNil(alongside.notice)
  }

  func testMoreMarginNotesArriveAndRefusalsAreExplained() async throws {
    var item = story()
    item.remarks = [
      Annotation(id: "old", type: "crux", anchorText: "First line", content: "Old", paragraph: 0)
    ]
    try library.add(item)
    var added = 2
    var refusal: String?
    var asked = [String: Any]()
    reader.transport = { [unowned self] _, path, args in
      guard path == "actions/moreNotes:add" else {
        guard path == "annotations:listByArticle" else { return quiet(path) }
        return Data(
          #"[{"_id":"old","type":"crux","anchorText":"First line","content":"Old"},{"_id":"new","type":"question","anchorText":"First line","content":"New"}]"#
            .utf8)
      }
      asked = args
      if let refusal { throw Refusal(reason: refusal) }
      return Data("\(added)".utf8)
    }
    let alongside = Alongside()
    let lines = item.paragraphs.count
    XCTAssertGreaterThan(lines, 1)
    await alongside.more(library.stories[0], at: lines - 1, account: reader)
    XCTAssertEqual(asked["articleId"] as? String, item.sync?.article)
    XCTAssertEqual(asked["progress"] as? Double, item.share(before: lines - 1))
    XCTAssertEqual(library.stories[0].remarks?.map(\.id), ["old", "new"])
    XCTAssertEqual(alongside.notice, "2 more notes in the margin.")
    XCTAssertFalse(alongside.writing || alongside.adding)
    added = 0
    await alongside.more(library.stories[0], account: reader)
    XCTAssertEqual(alongside.notice, "Nothing more here earned a note.")
    refusal = "This text has as many notes as its margin can carry."
    await alongside.more(library.stories[0], account: reader)
    XCTAssertEqual(alongside.problem, refusal)
    XCTAssertNil(alongside.notice)
    alongside.settled()
    XCTAssertNil(alongside.problem)
  }

  func testACopiedMarginNoteCarriesItsPassageAndSource() {
    let note = Annotation(
      id: "n", type: "crux", anchorText: "One <line>\nnext\n\nTwo", content: "It matters.\n\nA lot.",
      paragraph: 0)
    var item = Story(
      title: "Tides [again]", url: URL(string: "https://example.com/a_(b)?x=1&y=2"),
      paragraphs: ["One"])
    XCTAssertEqual(
      note.copied(from: item).text,
      "> One <line>\n> next\n>\n> Two\n\nIt matters.\n\nA lot.\n\n— [Tides \\[again\\]](https://example.com/a_%28b%29?x=1&y=2)"
    )
    XCTAssertEqual(
      note.copied(from: item).html,
      "<blockquote><p>One &lt;line&gt;<br>next</p><p>Two</p></blockquote><p>It matters.</p><p>A lot.</p><p>— <a href=\"https://example.com/a_(b)?x=1&amp;y=2\">Tides [again]</a></p>"
    )
    item.url = URL(string: "upload:abc")
    XCTAssertTrue(note.copied(from: item).text.hasSuffix("\n\n— Tides [again]"))
  }

  func testMarginNotesAreSteppedInReadingOrder() {
    var item = Story(title: "T", url: nil, paragraphs: ["Alpha then beta.", "Gamma."])
    item.remarks = [
      Annotation(id: "3", type: "crux", anchorText: "Gamma", content: "", paragraph: 1),
      Annotation(id: "2", type: "crux", anchorText: "beta", content: "", paragraph: 0),
      Annotation(id: "gone", type: "crux", anchorText: "x", content: "", paragraph: 9),
      Annotation(id: "1", type: "crux", anchorText: "Alpha", content: "", paragraph: 0),
    ]
    XCTAssertEqual(item.remarksInOrder.map(\.id), ["1", "2", "3"])
  }

  func testImpressionTagsAndWrittenAnswersAreSaved() async throws {
    var item = story()
    item.impressions = ["Useful"]
    item.prompts = ReflectionPrompts(
      _id: "r1", strongestPoint: "S", weakestAssumption: "W", credibleCounterview: "C",
      questionForYou: "Q")
    item.response = "My answer"
    try library.add(item)
    var sent = [String: [String: Any]]()
    reader.transport = { [unowned self] kind, path, args in
      if kind == "query" { return quiet(path) }
      sent[path] = args
      return Data("null".utf8)
    }
    await reader.flush()
    XCTAssertEqual(sent["impressions:save"]?["tags"] as? [String], ["Useful"])
    XCTAssertEqual(sent["reflections:saveResponse"]?["reflectionId"] as? String, "r1")
    XCTAssertEqual(sent["reflections:saveResponse"]?["userResponse"] as? String, "My answer")
    XCTAssertFalse(try XCTUnwrap(library.stories[0].sync).pending(library.stories[0]))
  }

  func testSummaryTopicsAndPromptsArriveWithTheArticle() async throws {
    try library.add(story())
    reader.transport = { _, path, _ in
      switch path {
      case "summaries:getByArticle":
        Data(
          #"{"_id":"s","gist":"Gist","thesis":"Point","ideas":[{"id":"i","label":"One","detail":"D","role":"claim","paragraphs":[1]}],"links":[],"modelName":"GPT-6.3 Astra"}"#
            .utf8)
      case "tags:forArticle": Data(#"[{"_id":"t","name":"Covenant"}]"#.utf8)
      default:
        Data(
          #"{"_id":"r","strongestPoint":"S","weakestAssumption":"W","credibleCounterview":"C","questionForYou":"Q","userResponse":"Before"}"#
            .utf8)
      }
    }
    await reader.enrich(library.stories[0].id)
    let item = library.stories[0]
    XCTAssertEqual(item.argument?.thesis, "Point")
    XCTAssertEqual(item.topics, ["Covenant"])
    XCTAssertEqual(item.response, "Before")
    XCTAssertFalse(try XCTUnwrap(item.sync).pending(item))
  }

  func testAskingShowsTheReplyAndFallsBackWithTheServersReason() async throws {
    try library.add(story())
    let conversations = Conversations()
    reader.transport = { _, path, args in
      XCTAssertEqual(path, "companion:respond")
      XCTAssertEqual(args["paragraphs"] as? [String], ["First line", "Second line"])
      return Data("\"It means tea ¶2.\"".utf8)
    }
    let thread = AnswerThread(mode: .explain, selection: "Second line", paragraph: 1)
    library.stories[0].put(thread)
    conversations.begin(thread, in: library.stories[0], library: library, account: reader)
    for _ in 0..<200 where conversations.live[thread.id] != nil {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(
      library.thread(thread.id, in: library.stories[0].id)?.transcript, "It means tea ¶2.")
    do {
      _ = try await Companion.answer(
        cloud: { throw Refusal(reason: "You have used today’s answers.") }, device: nil)
      XCTFail("This should not answer")
    } catch { XCTAssertEqual(error.localizedDescription, "You have used today’s answers.") }
  }

  func testRepliesToMarginNotesDoNotDuplicateInAccountNotes() {
    var item = story()
    item.sync?.noteRows = [
      AccountNote(_id: "n1", selectedText: "Second line", contentPlain: "Own note"),
      AccountNote(
        _id: "r1", selectedText: "Second line", contentPlain: "Reply to remark",
        annotationId: "ann-1"),
      AccountNote(
        _id: "r2", selectedText: "", contentPlain: "Unanchored reply", annotationId: "ann-1"),
      AccountNote(_id: "n2", selectedText: "", contentPlain: "Article note"),
    ]
    XCTAssertEqual(item.accountNotes(at: 1).map(\._id), ["n1"])
    XCTAssertEqual(item.articleNotes.map(\._id), ["n2"])
  }

  func testAlongsideTellingIncludesWritingWhenScrolled() async throws {
    var item = story()
    item.remarks = [
      Annotation(id: "old", type: "crux", anchorText: "First line", content: "Old", paragraph: 0)
    ]
    try library.add(item)
    let alongside = Alongside()
    var sawTellingWhileWriting = false
    reader.transport = { [unowned self] _, path, _ in
      if path == "articles:requestReannotate" {
        sawTellingWhileWriting = alongside.writing && alongside.telling
        return Data("\"unchanged\"".utf8)
      }
      return quiet(path)
    }
    await alongside.rewrite(library.stories[0], account: reader, every: .milliseconds(1))
    XCTAssertTrue(sawTellingWhileWriting)
    XCTAssertFalse(alongside.writing)
  }

  func testQueuedOfflineReplyAndHideFlushOnReconcile() async throws {
    var item = story()
    let remark = Annotation(
      id: "ann-1", type: "crux", anchorText: "First line", content: "Old", paragraph: 0)
    item.remarks = [remark]
    let queued = item.queueReply("My offline reply", on: remark)
    item.queueHide(remark: remark.id)
    XCTAssertTrue(try XCTUnwrap(item.sync).pending(item))
    XCTAssertEqual(item.queuedReplies(for: remark.id), [queued])
    XCTAssertEqual(item.remarks, [])
    try library.add(item)

    var createdArgs: [String: Any]?
    var dismissedID: String?
    var createdNote = false
    reader.transport = { [unowned self] _, path, args in
      if path == "userNotes:create" {
        createdArgs = args
        createdNote = true
        return Data("\"srv-reply\"".utf8)
      }
      if path == "userNotes:listByArticle" {
        guard createdNote else { return Data("[]".utf8) }
        return Data(
          #"[{"_id":"srv-reply","selectedText":"First line","contentPlain":"My offline reply","annotationId":"ann-1","clientKey":"\#(queued.id.uuidString)"}]"#
            .utf8)
      }
      if path == "annotations:markDismissed" {
        dismissedID = args["annotationId"] as? String
        return Data("null".utf8)
      }
      return quiet(path)
    }

    try await reader.reconcile(library.stories[0].id, refresh: false)
    XCTAssertEqual(createdArgs?["annotationId"] as? String, "ann-1")
    XCTAssertEqual(createdArgs?["clientKey"] as? String, queued.id.uuidString)
    XCTAssertEqual(createdArgs?["contentPlain"] as? String, "My offline reply")
    XCTAssertEqual(dismissedID, "ann-1")
    let synced = library.stories[0]
    XCTAssertNil(synced.sync?.queuedReplies)
    XCTAssertNil(synced.sync?.hiddenRemarks)
    XCTAssertFalse(try XCTUnwrap(synced.sync).pending(synced))
    XCTAssertEqual(synced.accountNotes(at: 0), [])
    XCTAssertEqual(synced.sync?.noteRows?.map(\._id), ["srv-reply"])
  }
}
