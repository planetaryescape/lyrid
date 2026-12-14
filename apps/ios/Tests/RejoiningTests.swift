import XCTest

@testable import Marginalia

@MainActor final class RejoiningTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!
  private var rows = [String: [[String: Any]]]()
  private var impression: [String: Any]?
  private var offline = false
  private var gone = false
  private var refreshes = 0
  private var allowed = Int.max
  private var during: (() -> Void)?
  private var refused = Set<String>()
  private var late = Set<String>()
  private var unseen = [String: [[String: Any]]]()
  private var leaves = false
  private var count = 0
  private let paragraphs = ["One line of tea", "Two", "Three"]

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
    reader.transport = { [unowned self] kind, path, args in
      if path == "readerBootstrap:get" {
        refreshes += 1
        if refreshes == 1 { during?() }
      }
      if offline || refreshes > allowed { throw ReaderError.unreachable }
      if refused.contains(path) { throw ReaderError.service }
      if leaves, path == "userNotes:listByArticle" {
        gone = true
        rows = [:]
      }
      if path == "highlights:create",
        let there = rows["highlights"]?.first(where: {
          $0["clientKey"] as? String == args["clientKey"] as? String
        }), there["paragraphIndex"] as? Int != args["paragraphIndex"] as? Int
      {
        throw ReaderError.service
      }
      if late.remove(path) != nil {
        let table = path == "userNotes:create" ? "notes" : "highlights"
        _ = change(path, args)
        unseen[table] = rows[table]?.popLast().map { [$0] }
        throw ReaderError.unreachable
      }
      let reply = kind == "query" ? answer(path, args) : change(path, args)
      return try JSONSerialization.data(withJSONObject: reply, options: .fragmentsAllowed)
    }
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
  }

  func testANewNoteNeverReplacesAnOlderOneOnTheSameParagraph() async throws {
    rows["notes"] = [note("old", "Old note")]
    var stored = article()
    stored.notes = [0: "Old note"]
    stored.sync?.notes = [0: "Old note"]
    stored.sync?.noteIDs = [0: "old"]
    var shown = article()
    shown.notes = [0: "New note"]
    try await settle(shown, over: stored)
    XCTAssertEqual(words("notes", "contentPlain"), ["New note", "Old note"])
    XCTAssertEqual(library.stories[0].notes[0], "Old note")
    XCTAssertEqual(library.stories[0].sync?.noteRows?.map(\.contentPlain), ["New note"])
  }

  func testDeletingANewNoteLeavesTheOlderOne() async throws {
    rows["notes"] = [note("old", "Old note"), note("new", "New note")]
    var stored = article()
    stored.notes = [0: "Old note"]
    stored.sync?.notes = [0: "Old note"]
    stored.sync?.noteIDs = [0: "old"]
    var shown = article()
    shown.sync?.notes = [0: "New note"]
    shown.sync?.noteIDs = [0: "new"]
    try await settle(shown, over: stored)
    XCTAssertEqual(words("notes", "contentPlain"), ["Old note"])
  }

  func testUnsentWritingFromBothCopiesReachesTheAccountOnce() async throws {
    impression = ["note": "First. Second."]
    var stored = article()
    stored.notes = [1: "Written offline"]
    stored.reflection = "First."
    stored.sync?.reflection = "First."
    stored.mark(0, range: NSRange(location: 0, length: 3), kind: "highlight", color: "yellow")
    var shown = article()
    shown.notes = [2: "Written since"]
    shown.reflection = "First. Second. Third."
    shown.sync?.reflection = "First. Second."
    shown.mark(0, range: NSRange(location: 0, length: 3), kind: "highlight", color: "yellow")
    try await settle(shown, over: stored)
    XCTAssertEqual(words("notes", "contentPlain"), ["Written offline", "Written since"])
    XCTAssertEqual(words("highlights", "text"), ["One"])
    XCTAssertEqual(impression?["note"] as? String, "First. Second. Third.")
    XCTAssertEqual(library.stories[0].reflection, "First. Second. Third.")
  }

  func testHighlightsWithDifferentNamesSurvive() async throws {
    rows["highlights"] = [
      [
        "_id": "stroke", "text": "One", "paragraphIndex": 0, "kind": "highlight",
        "color": "yellow", "source": "marginalia", "occurrence": 0,
      ]
    ]
    func marked() -> Story {
      var story = article()
      let stroke = PassageInk(
        remote: "stroke", paragraph: 0, text: "One", offset: 0, kind: "highlight", color: "yellow")
      story.ink = [stroke.id: stroke]
      story.sync?.ink = [stroke.id: stroke]
      return story
    }
    var shown = marked()
    shown.notes = [1: "Note"]
    XCTAssertEqual(article().following(marked()).ink?.values.map(\.remote), ["stroke"])
    try await settle(shown, over: marked())
    XCTAssertEqual(words("highlights", "text"), ["One"])
    XCTAssertEqual(library.stories[0].ink?.values.map(\.remote), ["stroke"])
  }

  func testKeptAndUnkeptConversationsSurviveOnce() async throws {
    rows["threads"] = [
      [
        "_id": "kept", "answerId": "one", "selection": "Two", "paragraphIndex": 1, "mode": "ask",
        "keptAt": 1,
        "turns": [
          ["role": "user", "content": "Why?"], ["role": "assistant", "content": "Because."],
        ],
      ]
    ]
    var stored = article()
    stored.threads = [thread("one", ["Why?", "Because."], remote: "kept")]
    stored.threads?.append(thread("mine", ["Stored?", "Yes."], remote: nil))
    var shown = article()
    shown.threads = [thread("other", ["Why?", "Because."], remote: "kept")]
    shown.threads?.append(thread("new", ["Shown?", "Yes."], remote: nil))
    try await settle(shown, over: stored)
    XCTAssertEqual(
      library.stories[0].threads?.compactMap(\.turns.first?.content).sorted(),
      ["Shown?", "Stored?", "Why?"])
    XCTAssertEqual(rows["threads"]?.count, 1)
  }

  func testWordsStayWithTheirParagraphWhenTheTextWasSplitDifferently() async throws {
    var stored = article()
    stored.paragraphs = ["Two"]
    var shown = article()
    shown.notes = [1: "About two", 2: "About three"]
    shown.mark(2, range: NSRange(location: 0, length: 5), kind: "highlight", color: "yellow")
    try await settle(shown, over: stored)
    XCTAssertEqual(words("notes", "selectedText"), ["Three", "Two"])
    XCTAssertEqual(words("highlights", "text"), ["Three"])
    XCTAssertEqual(library.stories[0].paragraphs, ["Two"])
  }

  func testTheNewestChoiceWins() async throws {
    var stored = article()
    stored.rating = 2
    stored.position = 2
    var shown = article()
    shown.rating = 5
    shown.favorite = true
    shown.position = 1
    try await settle(shown, over: stored)
    XCTAssertEqual(impression?["rating"] as? Int, 5)
    XCTAssertEqual(library.stories[0].rating, 5)
    XCTAssertTrue(library.stories[0].favorite)
    XCTAssertEqual(library.stories[0].position, 2)
  }

  func testAnOpenArticleIsNotSwappedUntilItCloses() async throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    let shown = article()
    try reopen(shown, over: stored)
    library.reading = [shown.id]
    await reader.flush()
    XCTAssertTrue(library.stories[0].notes.isEmpty)
    XCTAssertEqual(library.twins.count, 1)
    var asked = false
    library.onSave = { asked = true }
    library.reading = []
    XCTAssertTrue(asked)
    await reader.flush()
    await reader.flush()
    XCTAssertEqual(words("notes", "contentPlain"), ["Written offline"])
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testBothCopiesWaitThroughARestartAndALostConnection() async throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    var shown = article()
    shown.notes = [2: "Written since"]
    try reopen(shown, over: stored)
    offline = true
    await reader.flush()
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    XCTAssertEqual(library.stories.map(\.id), [shown.id])
    XCTAssertEqual(library.stories[0].notes, [2: "Written since"])
    XCTAssertEqual(library.twins.map(\.notes), [[1: "Written offline"]])
    offline = false
    await reader.flush()
    await reader.flush()
    XCTAssertEqual(words("notes", "contentPlain"), ["Written offline", "Written since"])
    XCTAssertTrue(library.twins.isEmpty)
    XCTAssertEqual(Library(directory: folder).twins, [])
  }

  func testNothingIsSwappedWhileTheAccountIsOutOfReach() async throws {
    rows["notes"] = [note("new", "New note")]
    var stored = article()
    stored.notes = [1: "Written offline"]
    var shown = article()
    shown.notes = [0: "New note"]
    shown.sync?.notes = [0: "New note"]
    shown.sync?.noteIDs = [0: "new"]
    try reopen(shown, over: stored)
    offline = true
    await reader.flush()
    XCTAssertEqual(library.stories[0].notes, [0: "New note"])
    XCTAssertEqual(library.twins.map(\.notes), [[1: "Written offline"]])
  }

  func testBothCopiesStayWhenTheConnectionDropsAfterTheSwap() async throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    var shown = article()
    shown.threads = [thread("mine", ["Shown?", "Yes."], remote: nil)]
    try reopen(shown, over: stored)
    allowed = 1
    await reader.flush()
    XCTAssertEqual(library.stories[0].notes, [1: "Written offline"])
    XCTAssertEqual(library.twins.count, 1)
    XCTAssertNil(library.twins[0].threads?.first)
    library.save()
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    XCTAssertEqual(library.stories[0].notes, [1: "Written offline"])
    XCTAssertEqual(library.twins.count, 1)
    library.stories[0].threads = nil
    allowed = .max
    for _ in 0..<3 { await reader.flush() }
    XCTAssertEqual(words("notes", "contentPlain"), ["Written offline"])
    XCTAssertNil(library.stories[0].threads)
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testWordsFromBothCopiesShowWhenTheAccountRefusesOne() async throws {
    refused = ["userNotes:create"]
    rows["notes"] = [note("new", "Just written")]
    rows["highlights"] = [
      [
        "_id": "stroke", "text": "One", "paragraphIndex": 0, "kind": "highlight",
        "color": "yellow", "source": "marginalia", "occurrence": 0,
      ]
    ]
    rows["threads"] = [
      [
        "_id": "kept", "answerId": "one", "selection": "Two", "paragraphIndex": 1, "mode": "ask",
        "keptAt": 1,
        "turns": [
          ["role": "user", "content": "Why?"], ["role": "assistant", "content": "Because."],
        ],
      ]
    ]
    impression = ["note": "Reflected"]
    var stored = article()
    stored.notes = [0: "Written offline"]
    var shown = article()
    shown.notes = [0: "Just written"]
    shown.sync?.notes = [0: "Just written"]
    shown.sync?.noteIDs = [0: "new"]
    try reopen(shown, over: stored)
    await reader.flush()
    XCTAssertEqual(library.stories[0].notes, [0: "Written offline"])
    XCTAssertEqual(library.stories[0].accountNotes(at: 0).map(\.contentPlain), ["Just written"])
    XCTAssertEqual(library.stories[0].ink?.values.map(\.text), ["One"])
    XCTAssertEqual(library.stories[0].threads?.map(\.remoteID), ["kept"])
    XCTAssertEqual(library.stories[0].reflection, "Reflected")
    refused = []
    for _ in 0..<3 { await reader.flush() }
    XCTAssertEqual(words("notes", "contentPlain"), ["Just written", "Written offline"])
    XCTAssertEqual(words("highlights", "text"), ["One"])
    XCTAssertEqual(rows["threads"]?.count, 1)
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testWordsTypedDuringTheRefreshAreSentBeforeTheSwap() async throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    try reopen(article(), over: stored)
    during = { [unowned self] in library.stories[0].notes[2] = "Typed just now" }
    await reader.flush()
    XCTAssertEqual(library.stories[0].notes, [2: "Typed just now"])
    XCTAssertEqual(library.twins.map(\.notes), [[1: "Written offline"]])
    for _ in 0..<3 { await reader.flush() }
    XCTAssertEqual(words("notes", "contentPlain"), ["Typed just now", "Written offline"])
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testAnArticleOpenedDuringTheRefreshIsNotSwapped() async throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    let shown = article()
    try reopen(shown, over: stored)
    during = { [unowned self] in library.reading = [shown.id] }
    await reader.flush()
    XCTAssertTrue(library.stories[0].notes.isEmpty)
    XCTAssertEqual(library.twins.map(\.notes), [[1: "Written offline"]])
  }

  func testAResponseKeepsItsBaseUntilTheOtherCopyHasOne() {
    var stored = article()
    stored.response = "A better answer"
    stored.sync?.response = "Old answer"
    var next = stored.following(article())
    XCTAssertEqual([next.response, next.sync?.response], ["A better answer", "Old answer"])
    var shown = article()
    shown.response = "Old answer"
    shown.sync?.response = "Old answer"
    next = stored.following(shown)
    XCTAssertEqual([next.response, next.sync?.response], ["A better answer", "Old answer"])
  }

  func testConversationsThatPartedAreBothKeptAndFindTheirPlace() {
    var stored = article()
    stored.paragraphs = ["Two"]
    stored.threads = [thread("one", ["Why?", "Because.", "Here?", "Yes."], remote: nil)]
    var shown = article()
    shown.threads = [thread("one", ["Why?", "Because.", "There?", "No."], remote: nil)]
    shown.threads?[0].paragraphEnd = 2
    let next = stored.following(shown)
    XCTAssertEqual(next.threads?.compactMap(\.turns.last?.content), ["Yes.", "No."])
    XCTAssertEqual(Set(next.threads?.map(\.id) ?? []).count, 2)
    XCTAssertEqual(next.threads?.last?.paragraph, 0)
    XCTAssertEqual(next.threads?.last?.paragraphEnd, 0)
    XCTAssertEqual(next.threads?.last?.dirty, false)
  }

  func testAConversationDeletedOfflineDoesNotReturn() {
    var stored = article()
    stored.sync?.droppedThreads = ["kept"]
    var shown = article()
    shown.threads = [thread("one", ["Why?", "Because."], remote: "kept")]
    XCTAssertNil(stored.following(shown).threads)
  }

  func testAFinishedBookPartStaysFinished() {
    var stored = article()
    stored.finished = true
    stored.sync?.finished = true
    stored.sync?.unit = 1
    var shown = article()
    shown.sync?.unit = 1
    XCTAssertTrue(stored.following(shown).finished)
  }

  func testBothCopiesShowWhenTheArticleIsGone() async throws {
    for unsent in [false, true] {
      gone = true
      refused = ["userNotes:create"]
      var stored = article()
      stored.notes = [1: "Written offline"]
      var shown = article()
      if unsent { shown.notes = [2: "Written since"] }
      try reopen(shown, over: stored)
      await reader.flush()
      XCTAssertEqual(library.stories.map(\.notes), [shown.notes, stored.notes])
      XCTAssertTrue(library.twins.isEmpty)
      library = Library(directory: folder)
      reader.library = library
      library.activate("a")
      XCTAssertEqual(library.stories.map(\.notes), [shown.notes, stored.notes])
    }
  }

  func testThreeCopiesEachKeepTheirAnswer() async throws {
    let copies = ["One", "Two", "Three"].map { words in
      var story = article()
      story.keptAnswers = [0: words]
      return story
    }
    try StoryStore(directory: folder).commit(copies)
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    XCTAssertEqual(library.twins.count, 2)
    for _ in 0..<5 { await reader.flush() }
    let kept = (rows["threads"] ?? []).compactMap {
      ($0["turns"] as? [[String: Any]])?.first?["content"] as? String
    }
    XCTAssertEqual(kept.sorted(), ["One", "Three", "Two"])
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testAChangedAnswerUpdatesItsOwnRow() async throws {
    rows["threads"] = [
      [
        "_id": "row", "answerId": "elsewhere-0", "selection": paragraphs[0], "paragraphIndex": 0,
        "mode": "ask", "keptAt": 1, "turns": [["role": "assistant", "content": "Before"]],
      ]
    ]
    var stored = article()
    stored.keptAnswers = [0: "After"]
    stored.sync?.answers = [0: "Before"]
    stored.sync?.answerIDs = [0: "row"]
    try await settle(article(), over: stored)
    XCTAssertEqual(rows["threads"]?.count, 1)
    XCTAssertEqual(library.stories[0].keptAnswers, [0: "After"])
  }

  func testAPlaceBeyondAShorterTextIsBroughtBack() async throws {
    var stored = article()
    stored.paragraphs = ["Two"]
    var shown = article()
    shown.position = 2
    try await settle(shown, over: stored)
    XCTAssertEqual(library.stories[0].position, 0)
  }

  func testAnUnsentRatingSurvivesACopyThatNeverRefreshed() async throws {
    impression = ["rating": 4, "tags": ["useful"]]
    var stored = article()
    stored.rating = 5
    stored.sync?.rating = 4
    stored.impressions = ["useful", "reread"]
    stored.sync?.impressions = ["useful"]
    try await settle(article(), over: stored)
    XCTAssertEqual(impression?["rating"] as? Int, 5)
    XCTAssertEqual(impression?["tags"] as? [String], ["useful", "reread"])
  }

  func testChoicesMadeInTheShownCopyCarryOver() {
    var shown = article()
    shown.favorite = true
    shown.saved = true
    shown.finished = true
    shown.position = 1
    shown.rating = 3
    shown.impressions = ["useful"]
    shown.response = "Mine"
    shown.pencil = [1: "Thought"]
    shown.audioPosition = 2
    shown.sync?.favorite = true
    shown.sync?.saved = true
    shown.sync?.finished = true
    shown.sync?.rating = 3
    shown.sync?.impressions = ["useful"]
    shown.sync?.response = "Mine"
    let next = article().following(shown)
    XCTAssertEqual(next.id, shown.id)
    XCTAssertTrue(next.favorite && next.saved == true && next.finished)
    XCTAssertTrue(next.sync?.favorite == true && next.sync?.saved == true)
    XCTAssertEqual(next.sync?.finished, true)
    XCTAssertEqual([next.rating, next.sync?.rating], [3, 3])
    XCTAssertEqual([next.impressions, next.sync?.impressions], [["useful"], ["useful"]])
    XCTAssertEqual([next.response, next.sync?.response], ["Mine", "Mine"])
    XCTAssertEqual(next.pencil, [1: "Thought"])
    XCTAssertEqual([next.position, next.audioPosition], [1, 2])
  }

  func testAFollowUpTheAccountRefusedStaysInOneConversation() {
    var stored = article()
    stored.threads = [thread("one", ["Why?", "Because."], remote: "kept")]
    var shown = article()
    var longer = thread("other", ["Why?", "Because.", "And?", "So."], remote: "kept")
    longer.refused = true
    shown.threads = [longer]
    let next = stored.following(shown)
    XCTAssertEqual(next.threads?.map(\.id), ["one"])
    XCTAssertEqual(next.threads?.map(\.turns.count), [4])
    XCTAssertEqual(next.threads?.map(\.remoteID), ["kept"])
  }

  func testCopiesOfAReplacedBookPartAreNotPaired() throws {
    var stored = article()
    stored.sync?.unitKey = "old"
    var shown = article()
    shown.sync?.unitKey = "new"
    try reopen(shown, over: stored)
    XCTAssertEqual(library.stories.count, 2)
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testDeletingAnArticleDeletesItsOtherCopy() throws {
    try reopen(article(), over: article())
    XCTAssertEqual(library.twins.count, 1)
    library.stories = []
    library.save()
    XCTAssertTrue(library.twins.isEmpty)
    library = Library(directory: folder)
    library.activate("a")
    XCTAssertTrue(library.stories.isEmpty)
  }

  func testDeletingAnArticleKeepsAnotherCopyWithUnsentWords() throws {
    var stored = article()
    stored.notes = [1: "Written offline"]
    let shown = article()
    try reopen(shown, over: stored)
    library.delete(shown.id)
    XCTAssertEqual(library.stories.map(\.notes), [[1: "Written offline"]])
    XCTAssertNotNil(library.message)
    library = Library(directory: folder)
    library.activate("a")
    XCTAssertEqual(library.stories.map(\.notes), [[1: "Written offline"]])
    library.delete(stored.id)
    XCTAssertTrue(Library(directory: folder).stories.isEmpty)
  }

  func testDeletingAnArticleLeavesNoCopyWithoutWriting() throws {
    let shown = article()
    try reopen(shown, over: article())
    library.delete(shown.id)
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertNil(library.message)
  }

  func testARemovedArticleNeverEmptiesItsOwnCopy() async throws {
    gone = true
    var story = article()
    let strokes = [0, 1].map {
      PassageInk(
        remote: "stroke-\($0)", paragraph: $0, text: paragraphs[$0], offset: 0,
        kind: "underline", color: "yellow")
    }
    story.sync?.ink = Dictionary(uniqueKeysWithValues: strokes.map { ($0.id, $0) })
    story.ink = [strokes[0].id: strokes[0]]
    story.notes = [0: "Synced"]
    story.sync?.notes = [0: "Synced", 1: "Deleted here"]
    story.sync?.noteIDs = [0: "first", 1: "second"]
    story.threads = [thread("one", ["Why?", "Because."], remote: "kept")]
    story.threads?.append(thread("two", ["Here?", "Yes."], remote: "other"))
    story.threads?[1].dirty = true
    try StoryStore(directory: folder).commit([story])
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    for _ in 0..<2 { await reader.flush() }
    XCTAssertEqual(library.stories[0].ink, story.ink)
    XCTAssertEqual(library.stories[0].notes, story.notes)
    XCTAssertEqual(library.stories[0].threads?.count, 2)
    XCTAssertEqual(reader.syncIssue, nil)
    XCTAssertTrue(reader.gone.contains(story.id))
  }

  func testARemovedArticleSaysSoWhenItsNewNoteIsRefused() async throws {
    gone = true
    refused = ["userNotes:create"]
    var story = article()
    story.notes = [0: "New"]
    try StoryStore(directory: folder).commit([story])
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    await reader.flush()
    XCTAssertEqual(reader.syncIssue, ReaderError.gone.plain)
  }

  func testBothCopiesOfARemovedArticleStopAskingToTryAgain() async throws {
    gone = true
    refused = ["userNotes:create"]
    var stored = article()
    stored.notes = [1: "Written offline"]
    try reopen(article(), over: stored)
    await reader.flush()
    XCTAssertEqual(reader.syncIssue, ReaderError.gone.plain)
    count = 0
    await reader.flush()
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(count, 0)
  }

  func testAWholeParagraphHighlightedInBothCopiesIsSentOnce() async throws {
    rows["highlights"] = [
      [
        "_id": "stroke", "text": paragraphs[0], "paragraphIndex": 0, "kind": "highlight",
        "color": "yellow", "source": "marginalia", "occurrence": 0,
      ]
    ]
    var stored = article()
    stored.marks = [0]
    var shown = article()
    let stroke = PassageInk(
      remote: "stroke", paragraph: 0, text: paragraphs[0], offset: 0, kind: "highlight",
      color: "yellow")
    shown.ink = [stroke.id: stroke]
    shown.sync?.ink = shown.ink
    try await settle(shown, over: stored)
    XCTAssertEqual(words("highlights", "text"), [paragraphs[0]])
    XCTAssertEqual(library.stories[0].marks, [0])
  }

  func testMarksAndKeptAnswersOfTheShownCopyStayInView() {
    var shown = article()
    shown.marks = [2]
    shown.sync?.marks = [2: "mark"]
    shown.keptAnswers = [1: "Because."]
    shown.sync?.answers = [1: "Because."]
    shown.sync?.answerIDs = [1: "answer"]
    let next = article().following(shown)
    XCTAssertEqual(next.marks, [2])
    XCTAssertEqual(next.sync?.marks, [2: "mark"])
    XCTAssertEqual(next.keptAnswers, [1: "Because."])
    XCTAssertEqual(next.sync?.answerIDs, [1: "answer"])
    XCTAssertEqual(next.sync?.pending(next), false)
    var stored = article()
    stored.sync?.marks = [2: "mark"]
    stored.keptAnswers = [1: "Mine."]
    let own = stored.following(shown)
    XCTAssertTrue(own.marks.isEmpty)
    XCTAssertEqual(own.keptAnswers, [1: "Mine."])
  }

  func testARefusedCopyLetsTheOtherOneShow() async throws {
    refused = ["userNotes:create"]
    var stored = article()
    stored.notes = [1: "Written offline"]
    var shown = article()
    shown.notes = [2: "Refused"]
    try reopen(shown, over: stored)
    for _ in 0..<2 { await reader.flush() }
    XCTAssertEqual(library.stories.count, 1)
    await reader.flush()
    XCTAssertEqual(library.stories.map(\.notes), [[2: "Refused"], [1: "Written offline"]])
    XCTAssertTrue(library.twins.isEmpty)
  }

  func testAnOutageNeverPartsTheCopies() async throws {
    refused = ["userNotes:create", "readerBootstrap:get"]
    var stored = article()
    stored.notes = [1: "Written offline"]
    try reopen(article(), over: stored)
    for _ in 0..<5 { await reader.flush() }
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertEqual(library.twins.count, 1)
  }

  func testAKeptAnswerSentTwiceKeepsItsName() async throws {
    var stored = article()
    stored.keptAnswers = [0: "Because."]
    rows["threads"] = [
      [
        "_id": "row", "answerId": stored.id.uuidString + "-0", "selection": paragraphs[0],
        "paragraphIndex": 0, "mode": "ask", "keptAt": 1,
        "turns": [["role": "assistant", "content": "Because."]],
      ]
    ]
    try await settle(article(), over: stored)
    XCTAssertEqual(rows["threads"]?.count, 1)
  }

  func testAWebsiteEditThatArrivesWhileYouTypeStays() async throws {
    for typed in ["A phone", nil] {
      rows["notes"] = [note("n", "A site")]
      refreshes = 0
      var story = article()
      story.notes = [0: "A"]
      story.sync?.notes = [0: "A"]
      story.sync?.noteIDs = [0: "n"]
      try open(story)
      during = { [unowned self] in library.stories[0].notes[0] = typed }
      try await reader.reconcile(story.id, refresh: true)
      for _ in 0..<2 { await reader.flush() }
      XCTAssertEqual(words("notes", "contentPlain"), [typed, "A site"].compactMap { $0 })
      XCTAssertEqual(library.stories[0].notes[0], typed)
      XCTAssertEqual(library.stories[0].sync?.noteRows?.map(\.contentPlain), ["A site"])
    }
  }

  func testALateMarginNoteIsUpdatedInsteadOfSavedTwice() async throws {
    late = ["userNotes:create"]
    var story = article()
    story.notes = [0: "First"]
    try open(story)
    await reader.flush()
    XCTAssertNotNil(library.stories[0].sync?.noteKeys?[0])
    library.stories[0].notes[0] = "First and more"
    for _ in 0..<2 { await reader.flush() }
    XCTAssertEqual(words("notes", "contentPlain"), ["First and more"])
    XCTAssertTrue(unseen.isEmpty)
    XCTAssertNil(reader.syncIssue)
    XCTAssertNil(library.stories[0].sync?.noteKeys?[0])
  }

  func testALateHighlightIsNotSavedTwice() async throws {
    late = ["highlights:create"]
    var story = article()
    story.marks = [1]
    try open(story)
    for _ in 0..<3 { await reader.flush() }
    XCTAssertEqual(words("highlights", "text"), ["Two"])
    XCTAssertTrue(unseen.isEmpty)
    XCTAssertEqual(library.stories[0].marks, [1])
    XCTAssertNil(reader.syncIssue)
  }

  func testALateHighlightYouRemovedIsTakenOffTheAccount() async throws {
    late = ["highlights:create"]
    var story = article()
    story.marks = [1]
    try open(story)
    await reader.flush()
    rows["highlights"] = unseen["highlights"]
    unseen = [:]
    library.stories[0].marks = []
    try await reader.reconcile(story.id, refresh: true)
    XCTAssertEqual(words("highlights", "text"), [])
    XCTAssertNil(library.stories[0].ink)
    XCTAssertTrue(library.stories[0].marks.isEmpty)
  }

  func testALateHighlightIsFoundAfterItsParagraphIsRenumbered() async throws {
    late = ["highlights:create"]
    var story = article()
    story.marks = [1]
    try open(story)
    await reader.flush()
    rows["highlights"] = unseen["highlights"]?.map { $0.merging(["paragraphIndex": 7]) { $1 } }
    unseen = [:]
    await reader.flush()
    XCTAssertEqual(rows["highlights"]?.count, 1)
    XCTAssertEqual(library.stories[0].sync?.marks[1], rows["highlights"]?[0]["_id"] as? String)
    XCTAssertNil(reader.syncIssue)
  }

  func testAMarginNoteThatFailsTwiceIsSavedOnce() async throws {
    late = ["userNotes:create"]
    var story = article()
    story.notes = [0: "First"]
    try open(story)
    await reader.flush()
    library.stories[0].notes[0] = "First and more"
    refused = ["userNotes:getBody"]
    await reader.flush()
    XCTAssertEqual(library.stories[0].sync?.noteTries?[0], ["First", "First and more"])
    refused = []
    for _ in 0..<2 { await reader.flush() }
    XCTAssertEqual(words("notes", "contentPlain"), ["First and more"])
    XCTAssertEqual(library.stories[0].notes, [0: "First and more"])
    XCTAssertNil(reader.syncIssue)
  }

  func testAMarginNoteYouClearedDoesNotArriveLate() async throws {
    late = ["userNotes:create"]
    var story = article()
    story.notes = [0: "First"]
    try open(story)
    await reader.flush()
    library.stories[0].notes[0] = nil
    try await reader.reconcile(story.id, refresh: true)
    rows["notes"] = unseen["notes"]
    unseen = [:]
    try await reader.reconcile(story.id, refresh: true)
    XCTAssertEqual(words("notes", "contentPlain"), [])
    XCTAssertEqual(library.stories[0].notes, [:])
    XCTAssertEqual(library.stories[0].sync?.noteRows, [])
  }

  func testAnArticleWithManyMarksKeepsSyncing() async throws {
    rows["highlights"] = (0..<500).map {
      [
        "_id": "h\($0)", "text": "Elsewhere \($0)", "kind": "highlight", "color": "yellow",
        "source": "marginalia",
      ]
    }
    var story = article()
    story.sync?.marks = [1: "beyond"]
    var sending = PassageInk(
      paragraph: 0, text: "tea", offset: 12, kind: "highlight", color: "yellow")
    story.ink = [sending.id: sending]
    sending.sentOccurrence = 0
    sending.sentParagraph = 0
    story.sync?.sendingStroke = sending
    try open(story)
    for _ in 0..<2 { await reader.flush() }
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(rows["highlights"]?.count, 501)
    let now = library.stories[0]
    XCTAssertTrue(now.marks.isEmpty)
    XCTAssertEqual(now.sync?.pending(now), false)
  }

  func testAnArticleRemovedDuringARefreshKeepsItsWords() async throws {
    rows["notes"] = [note("n", "Mine")]
    leaves = true
    var story = article()
    story.notes = [0: "Mine"]
    story.sync?.notes = [0: "Mine"]
    story.sync?.noteIDs = [0: "n"]
    try open(story)
    do {
      try await reader.reconcile(story.id, refresh: true)
      XCTFail("The refresh must stop")
    } catch { XCTAssertEqual(error as? ReaderError, .gone) }
    XCTAssertEqual(library.stories[0].notes, [0: "Mine"])
  }

  func testAFollowUpToAKeptAnswerIsSentAfterTheCopiesJoin() {
    var stored = article()
    stored.threads = [thread("one", ["Why?", "Because."], remote: "row")]
    var shown = article()
    shown.threads = [thread("one", ["Why?", "Because.", "And?", "So."], remote: nil)]
    let next = stored.following(shown)
    XCTAssertEqual(next.threads?.map(\.turns.count), [4])
    XCTAssertEqual(next.threads?.map(\.dirty), [true])
  }

  func testUnfinishedNotesFromBothCopiesStay() async throws {
    var stored = article()
    stored.keep("Stored words", for: NoteDraft(quote: "Two"), after: NoteAttempt.Record())
    var shown = article()
    shown.keep("Shown words", for: NoteDraft(quote: "Two"), after: NoteAttempt.Record())
    shown.keep("Whole", for: NoteDraft(), after: NoteAttempt.Record())
    XCTAssertTrue(stored.holdsUnsentWords)
    try await settle(shown, over: stored)
    let now = library.stories[0]
    XCTAssertEqual(
      now.resuming(NoteDraft(quote: "Two"))?.words, "Stored words\n\nShown words")
    XCTAssertEqual(now.resuming(NoteDraft())?.words, "Whole")
  }

  func testADiscardedNoteStaysDiscardedWhenTheConnectionDropped() async throws {
    var shown = article()
    let draft = NoteDraft(quote: "Two")
    shown.keep("Mine", for: draft, after: NoteAttempt.Record())
    try reopen(shown, over: article())
    allowed = 1
    await reader.flush()
    XCTAssertEqual(library.twins.count, 1)
    XCTAssertEqual(library.stories[0].resuming(draft)?.words, "Mine")
    library.stories[0].finish(draft)
    allowed = .max
    for _ in 0..<3 { await reader.flush() }
    XCTAssertTrue(library.twins.isEmpty)
    XCTAssertNil(library.stories[0].drafts)
  }

  func testJoiningUnfinishedNotesKeepsShortWordsAndEveryAttempt() {
    let draft = NoteDraft(quote: "Two")
    let first = NoteAttempt()
    first.record("<p>No</p>", seen: ["a"])
    let second = NoteAttempt()
    second.record("<p>Not now</p>", seen: ["b"])
    var stored = article()
    stored.keep("No", for: draft, after: first.record)
    var shown = article()
    shown.keep("Not now", for: draft, after: second.record)
    let kept = stored.following(shown).resuming(draft)
    XCTAssertEqual(kept?.words, "No\n\nNot now")
    XCTAssertEqual(kept?.attempt.sent.map(\.content), ["<p>No</p>", "<p>Not now</p>"])
    XCTAssertEqual(kept?.attempt.seen, ["a", "b"])
  }

  func testAnUnansweredFollowUpSurvivesAJoinAndARefresh() async throws {
    var shown = article()
    var asked = thread("talk", ["Why?", "Because."], remote: "row")
    asked.asked = "And then?"
    shown.threads = [asked]
    var stored = article()
    stored.threads = [thread("talk", ["Why?", "Because."], remote: "row")]
    rows["threads"] = [
      [
        "_id": "row", "answerId": "talk", "selection": "Two", "paragraphIndex": 1, "mode": "ask",
        "keptAt": 1,
        "turns": [
          ["role": "user", "content": "Why?"], ["role": "assistant", "content": "Because."],
        ],
      ]
    ]
    try await settle(shown, over: stored)
    XCTAssertEqual(library.stories[0].threads?.map(\.asked), ["And then?"])
  }

  func testAnotherAccountsCopyIsNeverPaired() throws {
    var other = article()
    other.accountID = "b"
    try reopen(article(), over: other)
    XCTAssertTrue(library.twins.isEmpty)
    XCTAssertEqual(library.stories.count, 1)
  }

  private func settle(_ shown: Story, over stored: Story) async throws {
    try reopen(shown, over: stored)
    for _ in 0..<3 { await reader.flush() }
    XCTAssertNil(reader.syncIssue)
    XCTAssertTrue(library.twins.isEmpty)
    XCTAssertEqual(library.stories.map(\.id), [shown.id])
    let story = library.stories[0]
    XCTAssertEqual(story.sync?.pending(story), false)
  }

  private func reopen(_ shown: Story, over stored: Story) throws {
    try open(shown, stored)
  }

  private func open(_ stories: Story...) throws {
    try? FileManager.default.removeItem(at: folder)
    try StoryStore(directory: folder).commit(stories)
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
  }

  private func article() -> Story {
    Story(
      title: "Tea", paragraphs: paragraphs, remoteID: "article", accountID: "a",
      sync: ReaderSync(article: "article"))
  }

  private func thread(_ id: String, _ words: [String], remote: String?) -> AnswerThread {
    var thread = AnswerThread(id: id, remoteID: remote, mode: .ask, selection: "Two", paragraph: 1)
    thread.turns = words.enumerated().map { $0 % 2 == 0 ? .reader($1) : .answer($1) }
    thread.kept = remote != nil
    return thread
  }

  private func note(_ id: String, _ words: String) -> [String: Any] {
    [
      "_id": id, "selectedText": paragraphs[0], "contentPlain": words,
      "content": AccountReader.noteHTML(words),
    ]
  }

  private func words(_ table: String, _ field: String) -> [String] {
    (rows[table] ?? []).compactMap { $0[field] as? String }.sorted()
  }

  private func answer(_ path: String, _ args: [String: Any]) -> Any {
    switch path {
    case "readerBootstrap:get":
      if gone { return NSNull() }
      return [
        "article": [
          "_id": "article", "title": "Tea", "content": paragraphs.joined(separator: "\n"),
        ], "isBook": false,
      ] as [String: Any]
    case "userNotes:listByArticle": return rows["notes"] ?? []
    case "userNotes:getBody":
      let row = rows["notes"]?.first { $0["_id"] as? String == args["noteId"] as? String }
      return row ?? NSNull()
    case "highlights:listByArticle": return rows["highlights"] ?? []
    case "companionThreads:listByArticle": return rows["threads"] ?? []
    case "annotations:listByArticle": return [Any]()
    case "impressions:getByArticle": return impression ?? NSNull()
    case "lovedArticles:isLoved": return rows["loved"] != nil
    case "savedArticles:isSaved": return false
    default: return NSNull()
    }
  }

  private func change(_ path: String, _ args: [String: Any]) -> Any {
    count += 1
    let id = "made-\(count)"
    if let key = args["clientKey"] as? String {
      for table in ["notes", "highlights"] {
        if let there = rows[table]?.first(where: { $0["clientKey"] as? String == key }) {
          return there["_id"] ?? id
        }
        if let there = unseen[table]?.first(where: { $0["clientKey"] as? String == key }) {
          rows[table, default: []].append(there)
          unseen[table] = nil
          return there["_id"] ?? id
        }
      }
    }
    switch path {
    case "userNotes:create": rows["notes", default: []].append(args.merging(["_id": id]) { $1 })
    case "userNotes:update":
      if let i = rows["notes"]?.firstIndex(where: {
        $0["_id"] as? String == args["noteId"] as? String
      }) {
        rows["notes"]?[i].merge(args) { $1 }
      }
    case "userNotes:remove":
      rows["notes"]?.removeAll { $0["_id"] as? String == args["noteId"] as? String }
    case "highlights:create":
      rows["highlights", default: []].append(
        args.merging(["_id": id, "source": "marginalia"]) { $1 })
    case "highlights:remove":
      rows["highlights"]?.removeAll { $0["_id"] as? String == args["highlightId"] as? String }
    case "companionThreads:keep":
      if let i = rows["threads"]?.firstIndex(where: {
        $0["answerId"] as? String == args["answerId"] as? String
      }) {
        rows["threads"]?[i].merge(args) { $1 }
        return rows["threads"]?[i]["_id"] ?? id
      }
      rows["threads", default: []].append(args.merging(["_id": id, "keptAt": 1]) { $1 })
    case "impressions:save": impression = (impression ?? [:]).merging(args) { $1 }
    case "lovedArticles:love": rows["loved"] = []
    default: break
    }
    return id
  }
}
