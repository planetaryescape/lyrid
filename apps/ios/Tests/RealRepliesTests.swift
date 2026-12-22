import XCTest

@testable import Marginalia

@MainActor final class RealRepliesTests: XCTestCase {
  private static let harbour = "The harbour that learned to listen"
  private static let lanterns = "Lanterns on the ridge road"
  private static let valley = "The unmarked valley"
  private static let owner = "default_user"

  private var replies = [String: Data]()
  private var variant = ""
  private var instead = [String: String]()
  private var unknown = [String]()
  private var calls = [(kind: String, path: String, args: [String: Any])]()
  private var folder: URL!
  private var account: AccountReader!
  private var library: Library!

  override func setUp() async throws {
    let file = try XCTUnwrap(
      Bundle(for: RealRepliesTests.self).url(forResource: "account", withExtension: "json"))
    for line in try String(contentsOf: file, encoding: .utf8).split(separator: "\n") {
      guard let gap = line.range(of: "\": ") else { continue }
      let key = line[..<gap.lowerBound].trimmingCharacters(in: CharacterSet(charactersIn: " \""))
      let value = line[gap.upperBound...]
      replies[key] = Data((value.last == "," ? value.dropLast() : value).utf8)
    }
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    account = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    account.library = library
    account.connected(Self.owner)
    account.scheduled?.cancel()
    account.transport = { [weak self] kind, path, args in
      guard let self else { throw ReaderError.service }
      calls.append((kind, path, args))
      if let text = instead[path] { return Data(text.utf8) }
      let key = "\(kind) \(path)"
      let page = (args["paginationOpts"] as? [String: Any])?["cursor"] as? String
      let wanted =
        path == "offlineSync:manifest"
        ? page == nil ? "" : "articles" : args["similar"] == nil ? variant : "similar"
      guard let reply = replies["\(key) (\(wanted))"] ?? replies[key] else {
        unknown.append(key)
        throw ReaderError.service
      }
      if path == "bibleReading:readComparison",
        var reading = try JSONSerialization.jsonObject(with: reply) as? [String: Any]
      {
        reading["token"] = args["displayToken"]
        return try JSONSerialization.data(withJSONObject: reading)
      }
      return reply
    }
  }

  override func tearDown() async throws {
    account.scheduled?.cancel()
    account.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
    XCTAssertEqual(unknown, [])
  }

  private func reply<T: Decodable>(_ key: String) throws -> T {
    try JSONDecoder().decode(T.self, from: XCTUnwrap(replies[key], key))
  }

  private func id(_ key: String) throws -> String { try reply(key) }

  private func sent(_ path: String) -> [[String: Any]] {
    calls.filter { $0.path == path }.map(\.args)
  }

  private func article(_ title: String) throws -> String {
    struct Header: Decodable {
      struct Article: Decodable { let title: String }
      let articleId: String
      let article: Article
    }
    let rows: [Header] = try reply("query articleMetadata:headers")
    return try XCTUnwrap(rows.first { $0.article.title == title }?.articleId)
  }

  private func read(_ part: String = "") async throws -> Story {
    variant = part
    let path = "query readerBootstrap:get"
    let sample: AccountArticle = try reply(
      replies["\(path) (\(part))"] == nil ? path : "\(path) (\(part))")
    let story = try await account.readArticle(
      try XCTUnwrap(sample.article?._id), unit: sample.unitIndex)
    account.scheduled?.cancel()
    XCTAssertNil(account.syncIssue)
    return story
  }

  private func latest(_ story: Story) throws -> Story {
    try XCTUnwrap(library.stories.first { $0.id == story.id })
  }

  func testTheLongArticleArrivesWithEverythingWrittenOnIt() async throws {
    let story = try await read()
    XCTAssertEqual(story.title, Self.harbour)
    XCTAssertEqual(story.author, "Sample Author One")
    XCTAssertEqual(story.url?.host(), "quayside-review.example.com")
    XCTAssertEqual(story.paragraphs.count, 42)
    XCTAssertTrue(
      try XCTUnwrap(story.paragraphs.first).hasPrefix("Every harbour keeps two records."))
    XCTAssertEqual(story.position, 12)
    XCTAssertEqual(story.margin, MarginState(status: "annotated"))
    XCTAssertTrue(story.favorite)
    XCTAssertEqual(story.saved, true)
    XCTAssertFalse(story.finished)
    XCTAssertNil(story.feed)
    XCTAssertNil(story.rating)

    XCTAssertEqual(
      Set((story.sync?.noteRows ?? []).map(\.contentPlain)),
      [
        "Agreed, and the table never asked it.",
        "The clerk asked first and measured second. That order is the whole method.",
      ])
    XCTAssertEqual(story.accountNotes(at: 2).count, 1)
    XCTAssertEqual(story.articleNotes, [])

    let ink = (story.ink ?? [:]).values.sorted { $0.paragraph < $1.paragraph }
    XCTAssertEqual(ink.map(\.color), ["green", "cobalt"])
    XCTAssertEqual(ink.map(\.kind), ["highlight", "underline"])
    XCTAssertEqual(ink.map(\.paragraph), [2, 7])
    XCTAssertEqual(ink.last?.text, "A number you cannot question is only a rumour with a ruler.")

    let remarks = story.remarks ?? []
    XCTAssertEqual(
      remarks.map(\.label), ["Crux", "Connection", "Connection", "Fallacy · False dilemma"])
    XCTAssertEqual(
      remarks.map(\.place), ["support", "in your library", "in your notes", "pushback"])
    XCTAssertTrue(
      remarks.allSatisfy { $0.range(in: story.paragraphs[$0.paragraph]) != nil })
    XCTAssertEqual(remarks[1].articleRefId, try article(Self.lanterns))
    XCTAssertEqual(remarks[2].vaultName, "Counting and caring")
    XCTAssertEqual(remarks[2].noteExcerpt, "A gauge is a promise to look again.")

    let threads = story.threads ?? []
    XCTAssertEqual(threads.map(\.label), ["Ask", "Simplify", "Crux"])
    XCTAssertEqual(threads.map(\.paragraph), [4, 5, 4])
    XCTAssertEqual(threads.map(\.modelName), ["GPT-6 Luna", nil, nil])
    XCTAssertEqual(threads.last.flatMap(story.remark(copiedBy:)), remarks[0])
    XCTAssertEqual(story.threads(beside: 4).map(\.label), ["Ask"])
    XCTAssertTrue(threads.allSatisfy(\.kept))
    XCTAssertEqual(threads[0].title, "Why did the table miss the sill?")
    XCTAssertEqual(threads[0].turns.count, 4)
    XCTAssertEqual(threads[0].preview, "The keepers, eleven years earlier.")
    XCTAssertEqual(threads[1].preview, "They kept the number and the story.")

    XCTAssertEqual(Set(calls.map(\.kind)), ["query"])
  }

  func testTheSummaryTopicsAndReflectionOpen() async throws {
    let id = try await read().id
    await account.enrich(id)
    let story = try XCTUnwrap(library.stories.first { $0.id == id })
    let argument = try XCTUnwrap(story.argument)
    XCTAssertEqual(
      argument.thesis, "A measurement is only useful when the people near it can correct it.")
    XCTAssertEqual(argument.modelName, "Claude Haiku 5.5")
    XCTAssertEqual(argument.ideas?.map(\.role), ["premise", "claim", "counterpoint"])
    XCTAssertEqual(argument.ideas?.flatMap(\.paragraphs), [1, 2, 3, 5, 6])
    XCTAssertEqual(argument.links?.map(\.relation), ["leads_to", "contrasts"])
    XCTAssertTrue(argument.words.contains("ends with a shared table"))
    XCTAssertEqual(story.topics, ["care", "measurement", "working waterfronts"])
    let closing = try XCTUnwrap(Closing(story.prompts))
    XCTAssertEqual(closing.question, "Where do you trust a number you have never checked?")
    XCTAssertEqual(story.response, "The water meter at home. I have never checked it.")
    XCTAssertFalse(try XCTUnwrap(story.sync).pending(story))
  }

  func testAFinishedArticleKeepsItsRatingAndWords() async throws {
    let story = try await read("finished")
    XCTAssertEqual(story.rating, 5)
    XCTAssertEqual(story.reflection, "Read it to the end in one sitting.")
    XCTAssertEqual(story.impressions, [])
  }

  func testABookPartOpensAtItsOwnPlace() async throws {
    let story = try await read("book")
    XCTAssertEqual(story.title, Self.valley)
    XCTAssertEqual(story.bookPart, "The unmarked bridge")
    XCTAssertNil(story.url)
    XCTAssertEqual(story.sync?.unit, 1)
    XCTAssertNotNil(story.sync?.unitKey)
    XCTAssertEqual(story.position, 2)
    XCTAssertEqual(
      story.sync?.noteRows?.map(\.contentPlain), ["Correct the paper, never the path."])
    XCTAssertEqual(story.ink?.values.map(\.text), ["they correct the paper"])
    XCTAssertEqual(story.ink?.values.map(\.color), ["blue"])
    XCTAssertEqual(story.threads?.map(\.mode), [.explain])
    XCTAssertEqual(story.remarks?.map(\.label), ["Strong point"])

    let lookup: BookLookup = try await account.query(
      "books:get", ["articleId": try XCTUnwrap(story.sync?.article)])
    let chapters = Chapter.list(lookup.book, copies: [1: story])
    XCTAssertEqual(
      chapters.map(\.title), ["Leaving the valley", "The unmarked bridge", "Winter quarters"])
    XCTAssertEqual(
      chapters.map(\.summary),
      [
        "The surveyors leave the valley with a map they do not trust.",
        "A bridge that is missing from the map changes the route.", nil,
      ])
    XCTAssertEqual(chapters.map(\.downloaded), [false, true, false])
    XCTAssertEqual(lookup.book?.nextUnit, 1)
    variant = "article"
    let none: BookLookup = try await account.query("books:get", ["articleId": ""])
    XCTAssertNil(none.book)
  }

  func testAFeedArticleNamesItsSource() async throws {
    let story = try await read("feed")
    XCTAssertEqual(story.title, "Notes from lock number 2")
    XCTAssertEqual(story.feed?.title, "Tide Words")
    XCTAssertEqual(story.feed?.isActive, true)
  }

  func testTheOfflineLibraryUnderstandsTheRealList() async throws {
    let books: OfflinePage = try reply("query offlineSync:manifest")
    let articles: OfflinePage = try reply("query offlineSync:manifest (articles)")
    XCTAssertEqual(books.page.map(\.isBook), [true])
    XCTAssertEqual(books.page.first?.place?.unit, 1)
    XCTAssertEqual(articles.page.count, 12)
    XCTAssertTrue(articles.page.allSatisfy { !$0.isBook && !$0.contentVersion.isEmpty })
    XCTAssertTrue(articles.isDone)

    variant = "book"
    account.offline.sync(manual: true)
    await account.offline.wait()
    account.scheduled?.cancel()
    XCTAssertNil(account.offline.problem)
    XCTAssertEqual(account.offline.record.total, 13)
    XCTAssertEqual(account.offline.record.books, 1)
    let part = try XCTUnwrap(library.stories.first)
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertEqual(part.title, Self.valley)
    XCTAssertEqual(part.sync?.unit, 1)
    XCTAssertEqual(part.stamp?.version, "4")
    XCTAssertEqual(part.stamp?.automatic, true)
    XCTAssertEqual(part.position, 2)
    XCTAssertEqual(Set(calls.map(\.kind)), ["query"])
  }

  func testPageCountsMatchTheParagraphsOnThePhone() async throws {
    let story = try await read()
    let source: PageSource? = try await account.mutate("readingPages:prepareSource", [:])
    let pages = try XCTUnwrap(source)
    XCTAssertEqual(pages.nativeIndices, Array(story.paragraphs.indices))
    XCTAssertEqual(
      pages.nativeWords,
      story.paragraphs.map { $0.split(whereSeparator: \.isWhitespace).count })
    XCTAssertEqual(pages.timeZone, "Europe/Warsaw")
    XCTAssertEqual(pages.goalWords, 300)
    let index = try XCTUnwrap(library.stories.firstIndex { $0.id == story.id })
    library.stories[index].pageSource = pages
    XCTAssertEqual(library.stories[index].sharedLines, story.paragraphs)
  }

  func testChangesReachTheAccountAndKeepTheirNewIDs() async throws {
    let before = try await read()
    let index = try XCTUnwrap(library.stories.firstIndex { $0.id == before.id })
    library.stories[index].notes[9] = "A new note"
    library.stories[index].marks.insert(10)
    library.stories[index].mark(
      11, range: NSRange(location: 0, length: 12), kind: "highlight", color: "pink")
    library.stories[index].keptAnswers = [9: "A short answer"]
    var thread = AnswerThread(mode: .ask, selection: before.paragraphs[8], question: "Why?")
    thread.paragraph = 8
    thread.turns = [.answer("Because.")]
    thread.kept = true
    thread.dirty = true
    library.stories[index].put(thread)
    library.stories[index].favorite = false
    library.stories[index].saved = false
    library.stories[index].rating = 4
    library.stories[index].response = "Every gauge."
    library.stories[index].position = 20
    library.stories[index].finished = true
    try await account.reconcile(before.id, refresh: false)
    account.scheduled?.cancel()
    let sync = try XCTUnwrap(latest(before).sync)
    XCTAssertEqual(sync.noteIDs[9], try id("mutation userNotes:create"))
    XCTAssertEqual(sync.marks[10], try id("mutation highlights:create"))
    XCTAssertEqual(sync.answerIDs[9], try id("mutation companionThreads:keep"))
    XCTAssertEqual(
      try latest(before).threads?.first { $0.id == thread.id }?.remoteID,
      try id("mutation companionThreads:keep"))
    XCTAssertNil(sync.sendingStroke)
    XCTAssertFalse(sync.pending(try latest(before)))
    for path in [
      "lovedArticles:unlove", "savedArticles:unsave", "impressions:save",
      "reflections:saveResponse", "readingActivity:checkpoint",
    ] { XCTAssertEqual(sent(path).count, 1, path) }
    XCTAssertEqual(sent("readingActivity:checkpoint").first?["finished"] as? Bool, true)

    let kept = try XCTUnwrap(library.stories.firstIndex { $0.id == before.id })
    let remote = try XCTUnwrap(before.threads?.first)
    library.stories[kept].threads?.removeAll { $0.id != remote.id }
    library.stories[kept].threads?[0].turns.append(.reader("And after that?"))
    library.stories[kept].threads?[0].dirty = true
    library.stories[kept].sync?.droppedThreads = [try XCTUnwrap(before.threads?.last?.remoteID)]
    library.stories[kept].finished = false
    library.stories[kept].favorite = true
    library.stories[kept].saved = true
    try await account.reconcile(before.id, refresh: false)
    account.scheduled?.cancel()
    for path in [
      "companionThreads:updateTurns", "companionThreads:remove", "articles:restore",
      "lovedArticles:love", "savedArticles:save",
    ] { XCTAssertEqual(sent(path).count, 1, path) }
    XCTAssertNil(account.syncIssue)
  }

  func testInkAndNotesChangeUnderTheirAccountIDs() async throws {
    let story = try await read()
    let index = try XCTUnwrap(library.stories.firstIndex { $0.id == story.id })
    let ink = try XCTUnwrap(story.ink?.values.first { $0.color == "green" })
    library.stories[index].ink?[ink.id]?.color = "blue"
    library.stories[index].ink?[ink.id]?.imported = false
    try await account.reconcile(story.id, refresh: false)
    account.scheduled?.cancel()
    XCTAssertEqual(sent("highlights:setColor").first?["highlightId"] as? String, ink.remote)
    XCTAssertEqual(sent("highlights:setColor").first?["color"] as? String, "blue")
    library.stories[index].ink?[ink.id] = nil
    try await account.reconcile(story.id, refresh: false)
    account.scheduled?.cancel()
    XCTAssertEqual(sent("highlights:remove").first?["highlightId"] as? String, ink.remote)

    let note = try XCTUnwrap(story.sync?.noteRows?.first)
    try await account.write("Changed", draft: NoteDraft(note: note), in: story.id)
    XCTAssertEqual(sent("userNotes:update").first?["noteId"] as? String, note._id)
    try await account.write(nil, draft: NoteDraft(note: note), in: story.id)
    XCTAssertEqual(sent("userNotes:remove").first?["noteId"] as? String, note._id)
    try await account.write("New words", draft: NoteDraft(quote: "quote"), in: story.id)
    XCTAssertEqual(
      try latest(story).sync?.noteRows?.last?._id, try id("mutation userNotes:create"))
  }

  func testABookPlaceAndADefinitionAreRecorded() async throws {
    let story = try await read("book")
    let index = try XCTUnwrap(library.stories.firstIndex { $0.id == story.id })
    library.stories[index].position = 3
    try await account.reconcile(story.id, refresh: false)
    account.scheduled?.cancel()
    let place = try XCTUnwrap(sent("books:recordProgress").first)
    XCTAssertEqual(place["unitIndex"] as? Int, 1)
    XCTAssertEqual(place["unitKey"] as? String, story.sync?.unitKey)

    let context = try XCTUnwrap(
      DefinitionContext(story: story, paragraph: 0, selection: "surveyors"))
    let record = try DefinitionRecord(context: context, answer: "People who measure land.")
    try library.recordDefinition(record, for: latest(story))
    try await account.flushDefinitions(story.id)
    account.scheduled?.cancel()
    XCTAssertEqual(sent("lookups:record").first?["word"] as? String, "surveyors")
    XCTAssertNil(try latest(story).dictionaryLookups)
  }

  func testMarginNotesOpenTheArticleTheyPointTo() async throws {
    let story = try await read()
    let remark = try XCTUnwrap(story.remarks?.first { $0.articleRefId != nil })
    let found: AnnotationSheet.Reference? = try await account.query(
      "annotations:referencedArticle", ["annotationId": remark.id])
    let reference = try XCTUnwrap(found)
    XCTAssertEqual(reference.title, Self.lanterns)
    XCTAssertEqual(reference.estimatedReadMinutes, 3)
    XCTAssertTrue(reference.read)
    XCTAssertTrue(reference.saved)
    XCTAssertEqual(
      story.sync?.noteRows?.filter { $0.annotationId == story.remarks?.first?.id }.count, 1)
    try await account.send("annotations:markViewed", ["annotationId": remark.id])
    try await account.send("annotations:markDismissed", ["annotationId": remark.id])
  }

  func testMarginNotesAheadAreAskedForOnce() async throws {
    let story = try await read()
    let alongside = Alongside()
    let turn = Task { await alongside.reached(10, in: story, account: account) }
    for _ in 0..<200 where !alongside.writing { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertTrue(alongside.writing)
    turn.cancel()
    await turn.value
    let busy: [Int] = try await account.query("alongside:workingSections", [:])
    XCTAssertEqual(busy, [1])
    let rewrite = Task {
      await alongside.rewrite(story, account: account, every: .milliseconds(1))
    }
    await rewrite.value
    XCTAssertNil(alongside.problem)
    XCTAssertEqual(
      alongside.notice, "The new notes are taking a while. They appear here when they are ready.")
    account.scheduled?.cancel()
  }

  func testEveryShelfShowsItsRows() async throws {
    let next = try await AccountShelf.upNext.page(after: nil, from: account)
    XCTAssertEqual(next.rows.count, 9)
    XCTAssertEqual(
      next.rows.first,
      ShelfRow(
        id: next.rows[0].id, title: Self.valley, details: ["Book · 3 parts", "Reading"],
        kind: .book))
    XCTAssertEqual(next.rows[1].details, ["feeds.example.com", "1 min"])
    XCTAssertNotNil(next.cursor)
    let books = try await AccountShelf.books.page(after: nil, from: account)
    XCTAssertEqual(books.rows.map(\.title), [Self.valley])

    let saved = try await AccountShelf.saved.page(after: nil, from: account)
    XCTAssertEqual(
      saved.rows.map(\.title), ["Notes from lock number 1", Self.lanterns, Self.harbour])
    XCTAssertEqual(saved.rows.last?.details, ["Sample Author One", "10 min", "Reading"])
    XCTAssertEqual(saved.rows.last?.kind, .article)
    XCTAssertNil(saved.cursor)
    let loved = try await AccountShelf.loved.page(after: nil, from: account)
    XCTAssertEqual(loved.rows.map(\.title), [Self.harbour, Self.lanterns])

    let finished = try await AccountShelf.finished.page(after: nil, from: account)
    XCTAssertEqual(finished.rows.map(\.rating), [5, 4])
    XCTAssertEqual(finished.rows.map(\.details), [["Sample Author Two"], ["useful, calm"]])
    XCTAssertEqual(finished.rows.last?.note, "The sentence of doubt is the part worth copying.")

    let counts = ShelfCounts()
    await counts.load(account)
    XCTAssertEqual(
      [.upNext, .saved, .loved, .finished].map(counts.label),
      ["Up next · 12", "Saved · 4", "Loved · 2", "Finished · 2"])
  }

  func testSearchAndTopicsFindTheSamples() async throws {
    let search = ShelfSearch()
    await search.find("gauge", owner: Self.owner, from: account)
    XCTAssertFalse(search.failed)
    XCTAssertTrue(search.partial)
    XCTAssertEqual(search.rows.first?.title, Self.harbour)
    XCTAssertEqual(
      search.rows.first?.details, ["quayside-review.example.com", "10 min", "Reading"])
    XCTAssertGreaterThan(search.rows.count, 20)
    XCTAssertEqual(
      search.rows.first { $0.title == Self.valley }?.details,
      ["Sample Author Three", "12 min", "Reading"])
    XCTAssertEqual(Set(search.rows.map(\.id)).count, search.rows.count)

    let topic = try await TaggedEntry.page("measurement", after: nil, from: account)
    XCTAssertEqual(topic.rows.count, 5)
    XCTAssertEqual(topic.rows[3].details, ["slowlight.example.org", "3 min", "Finished"])
    XCTAssertEqual(topic.rows[4].details, ["quayside-review.example.com", "10 min", "Reading"])
  }

  func testShelfActionsUnderstandTheirReplies() async throws {
    let id = try article(Self.harbour)
    let state = try await ShelfMembership.read(
      id, owner: Self.owner, account: account, stories: [])
    XCTAssertEqual(
      [state.saved, state.loved, state.archived, state.book], [true, true, false, false])
    func apply(_ action: ShelfAction) async throws -> Double? {
      try await action.apply(id, owner: Self.owner, account: account, library: library)
    }
    let archived = try await apply(.archive)
    XCTAssertEqual(archived, 1_778_324_622_000)
    for action in [
      ShelfAction.restore(reset: false), .save(true), .save(false), .love(true), .love(false),
    ] {
      let time = try await apply(action)
      XCTAssertNil(time)
    }
  }

  func testTheNotebookGathersNotesAnswersAndMarks() async throws {
    let book = Notebook(source: account)
    await book.refresh()
    XCTAssertNil(book.failure)
    XCTAssertFalse(book.hasMore)
    XCTAssertEqual(book.notes.rows.count, 4)
    XCTAssertEqual(book.answers.rows.map(\.label), ["Explain", "Crux", "Simplify", "Ask"])
    XCTAssertEqual(book.marks.rows.map(\.color), ["blue", "pink", "cobalt", "green"])
    XCTAssertEqual(book.groups.count, 3)
    let harbour = try article(Self.harbour)
    XCTAssertEqual(book.headers[harbour]?.article?.title, Self.harbour)
    XCTAssertEqual(book.groups.first { $0.article == harbour }?.items.count, 7)
    XCTAssertEqual(book.notes.rows.first?.unitIndex, 1)

    await book.search("clerk")
    let hits = book.hits(for: "clerk", beyond: [])
    XCTAssertEqual(hits.map(\.kind), ["note", "highlight"])
    XCTAssertEqual(hits.last?.place.paragraph, 2)
    XCTAssertEqual(hits.first?.articleTitle, Self.harbour)

    let note = try XCTUnwrap(book.notes.rows.first)
    let body = try await book.body(of: note)
    XCTAssertEqual(body?.contentPlain, "Correct the paper, never the path.")
    let answer = try XCTUnwrap(book.answers.rows.first)
    let transcript = try await book.transcript(of: answer)
    XCTAssertEqual(transcript?.turns.map(\.content), ["They trust the ground first."])
    XCTAssertEqual(transcript?.legacyOversized, false)
    await book.delete(.note(note))
    await book.delete(.answer(answer))
    XCTAssertNil(book.failure)
    XCTAssertEqual(book.groups.flatMap(\.items).count, 10)
  }

  func testTheIdeaMapOpensAndLeadsBackToTheArticle() async throws {
    let map = IdeaMapModel()
    await map.load(account)
    XCTAssertNil(map.issue)
    let graph = try XCTUnwrap(map.graph)
    XCTAssertEqual(graph.current?.label, "Correct the paper, never the path.")
    XCTAssertEqual(Set(graph.nodes.map(\.kind)), Set(IdeaGraph.Node.kinds))
    XCTAssertTrue(graph.nodes.contains { $0.kind == "vault" && $0.via != nil })
    XCTAssertTrue(
      graph.edges.contains { $0.reasons.map(\.text).contains("Close in meaning") })
    let detail = try XCTUnwrap(map.detail)
    XCTAssertEqual(detail.articleTitle, Self.valley)
    XCTAssertTrue(detail.canWrite)

    variant = "book"
    let place = try await detail.place(using: account)
    XCTAssertEqual(place.unit, 1)
    XCTAssertEqual(place.quote, detail.quote)
    for kind in ["answer", "highlight"] {
      let node = try XCTUnwrap(graph.nodes.first { $0.kind == kind })
      let other = IdeaGraph.Detail(
        key: node.key, kind: kind, text: "", quote: nil, prompt: nil, filePath: nil,
        articleId: detail.articleId, articleTitle: nil, canWrite: true, createdAt: 0)
      let place = try await other.place(using: account)
      XCTAssertEqual(place.unit, 1, kind)
      XCTAssertEqual(place.quote, "they correct the paper", kind)
      XCTAssertEqual(place.paragraph, 0, kind)
    }

    let found: [IdeaGraph.Node] = try await account.query("ideaGraph:search", ["query": "clerk"])
    XCTAssertEqual(found.map(\.title).count, 3)
    XCTAssertEqual(found.first?.kind, "note")
    let warmed: [IdeaMapModel.WarmedLeaf] = try await account.invoke(
      "action", "actions/ideaNeighbours:warm", ["targets": []])
    XCTAssertEqual(warmed.count, 1)
    XCTAssertEqual(warmed.first?.graph.centre, warmed.first?.key)
    XCTAssertEqual(warmed.first?.detail.key, warmed.first?.key)
    let edge = try XCTUnwrap(graph.edges.first)
    let args = graph.explanationArguments(edge)
    variant = ""
    let path = "actions/explainIdeaEdge:explain"
    let written: IdeaGraph.Explanation = try await account.invoke("action", path, args)
    XCTAssertEqual(written.text, "Both treat a measurement as something people look after.")
    variant = "known"
    let known: IdeaGraph.Explanation = try await account.invoke("action", path, args)
    XCTAssertEqual(known.text, "Same article: The unmarked valley")
    let key: String = try await account.mutate("ideaLinks:writeConnected", [:])
    XCTAssertTrue(key.hasPrefix("note:"))
    try await account.send("ideaLinks:link", [:])
    try await account.send("ideaLinks:unlink", [:])
  }

  func testTheDeskPicksWhatFitsTheTime() async throws {
    let picks = AccountPicks()
    let ask = AccountAsk(owner: Self.owner, time: .ten, topic: "", visit: 0)
    await picks.load(ask, from: account)
    XCTAssertEqual(picks.deal.phase, .ready)
    XCTAssertEqual(picks.deal.cards.map(\.title), ["Notes from lock number 2", Self.harbour])
    XCTAssertEqual(picks.deal.cards.first?.reason, "Fits your 10-minute window")
    XCTAssertEqual(picks.deal.cards.last?.source, "Sample Author One")
    await picks.more(from: account)
    let part = try XCTUnwrap(picks.deal.cards.first { $0.unit != nil })
    XCTAssertEqual(part.title, "The unmarked valley · Part 2 of 3")
    XCTAssertEqual(part.unit, 1)
    XCTAssertTrue(picks.deal.more)

    let card = try XCTUnwrap(picks.deal.cards.last { $0.title == Self.harbour })
    picks.record(.opened, card, to: account)
    await picks.prepare([card], with: account)
    await picks.checkSaved(card, from: account)
    XCTAssertEqual(picks.saved[card.article], true)
    try await picks.save(false, card, to: account)
    for _ in 0..<200 where sent("sessions:updateStatus").isEmpty {
      try await Task.sleep(for: .milliseconds(5))
    }
    XCTAssertEqual(
      sent("sessions:updateStatus").first?["sessionId"] as? String,
      try id("mutation sessions:create"))
    XCTAssertEqual(
      sent("sessions:recordInteraction").first?["articleId"] as? String, card.article)

    instead = [
      "suggestions:forWindow": "[]",
      "suggestions:moreForWindow": #"{"page":[],"isDone":true,"continueCursor":""}"#,
    ]
    let five = AccountAsk(owner: Self.owner, time: .five, topic: "", visit: 0)
    await picks.load(five, from: account)
    XCTAssertEqual(picks.deal.shortest?.title, "Daily round-up 4")
    XCTAssertEqual(picks.deal.shortest?.reason, "The shortest is 1 min.")
  }

  func testTheDeskPicksUpWhereReadingStopped() async throws {
    let picks = AccountPicks()
    func rest(_ visit: Int) -> AccountAsk {
      AccountAsk(owner: Self.owner, time: nil, topic: "", visit: visit)
    }
    await picks.load(rest(0), from: account)
    let card = try XCTUnwrap(picks.deal.cards.first)
    XCTAssertEqual(card.title, "Notes from lock number 2")
    XCTAssertEqual(card.minutes, 3)
    XCTAssertEqual(try XCTUnwrap(card.progress), 0.571, accuracy: 0.001)
    variant = "book"
    await picks.load(rest(1), from: account)
    XCTAssertEqual(picks.deal.cards.first?.reason, "Pick up at part 2 of 3.")
    XCTAssertEqual(picks.deal.cards.first?.unit, 1)
    let copy = try await picks.open(
      DeskOffer(try XCTUnwrap(picks.deal.cards.first), copy: nil), copy: nil, from: account)
    XCTAssertEqual(copy.bookPart, "The unmarked bridge")
    variant = ""
    instead = ["sessions:getContinue": #"{"ready":true,"item":null}"#]
    await picks.load(rest(2), from: account)
    let due: [Revisit] = try reply("query lovedArticles:getDueForReview")
    XCTAssertEqual(Set(due.map(\.article.title)), [Self.harbour, Self.lanterns])
    XCTAssertEqual(picks.deal.revisit, try XCTUnwrap(due.first))
    XCTAssertEqual(picks.deal.revisit?.loved, "7 days ago")
    let state = await DeskRest.read(from: account)
    XCTAssertEqual(state, .quiet)
    instead = ["home:counts": #"{"annotatedTotal":0}"#]
    let arriving = await DeskRest.read(from: account)
    XCTAssertEqual(arriving, .arriving)
    try await account.send("lovedArticles:advanceReview", [:])
    try await account.send("lovedArticles:snooze", [:])
  }

  func testATopicFindsArticlesPassagesAndNotes() async throws {
    let picks = AccountPicks()
    var ask = AccountAsk(owner: Self.owner, time: nil, topic: "harbour", visit: 0)
    ask.scope = .mixed
    await picks.load(ask, from: account)
    let found = picks.deal.found
    XCTAssertNil(found.trouble)
    XCTAssertEqual(found.quick.first?.title, Self.harbour)
    XCTAssertGreaterThan(found.ranked.count, 20)
    XCTAssertEqual(found.passages.map(\.title), ["Romans 8", "John 1:1-4"])
    XCTAssertEqual(found.passages.map(\.minutes), [6, 1])
    XCTAssertEqual(found.notes.map(\.kind), ["note", "highlight"])
    XCTAssertEqual(
      found.reasons, [try article(Self.harbour): "It follows a gauge and the people who read it."])
    let choices: BibleChoice.Suggestions = try await account.invoke(
      "action", "actions/bible:suggest", [:])
    XCTAssertEqual(choices.passages.map(\.title), ["Nothing in the way", "The opening"])

    let waiting = AccountCard(
      article: try article(Self.lanterns), unit: nil, title: Self.lanterns, url: nil, source: "",
      minutes: nil, progress: nil, role: .topic, reason: "", deferred: true)
    for _ in 0..<2 { await picks.prepare([waiting], with: account) }
    XCTAssertEqual(sent("articles:annotateAhead").count, 1)

    variant = "bible"
    let card = try XCTUnwrap(found.passages.last)
    let passage = try await picks.open(DeskOffer(card, copy: nil), copy: nil, from: account)
    account.scheduled?.cancel()
    XCTAssertEqual(passage.scripture?.reference, card.title)
    XCTAssertEqual(
      sent("actions/bible:openReading").compactMap { $0["reference"] as? String }, [card.article])
  }

  func testTheLibrarianAnswersWithItsArticles() async throws {
    let thread = LibraryThread()
    await thread.ask("What do I know about gauges?", account: account)
    XCTAssertNil(thread.problem)
    let exchange = try XCTUnwrap(thread.exchanges.first)
    XCTAssertTrue(exchange.answer.hasPrefix("Two of your articles agree"))
    XCTAssertEqual(exchange.articles.map(\.title), [Self.harbour, Self.lanterns])
    XCTAssertEqual(
      exchange.articles.map(\.details),
      [
        ["quayside-review.example.com", "10 min"], ["slowlight.example.org", "3 min"],
      ])
  }

  func testAQuestionAndASummaryComeBack() async throws {
    let story = try await read()
    let talk = Conversations()
    let thread = AnswerThread(
      mode: .ask, selection: story.paragraphs[4], question: "Why?", paragraph: 4)
    library.put(thread, in: story.id)
    talk.begin(thread, in: try latest(story), library: library, account: account)
    for _ in 0..<200 where talk.live[thread.id] != nil {
      try await Task.sleep(for: .milliseconds(5))
    }
    XCTAssertEqual(
      library.thread(thread.id, in: story.id)?.preview,
      "The table was printed for the quay, so it missed the lock [¶5].")
    let _: Acknowledgement = try await account.invoke(
      "action", "actions/summarize:generate", [:])
  }

  func testLinksFindTheirArticle() async throws {
    let peek = LinkPeek(try XCTUnwrap(URL(string: "https://slowlight.example.org/a")))
    await peek.look(account)
    XCTAssertEqual(peek.match?.title, Self.lanterns)
    XCTAssertEqual(peek.match?.estimatedReadMinutes, 3)
    XCTAssertTrue(peek.saved)
    let saved = await peek.save(account)
    XCTAssertEqual(saved, try article(Self.lanterns))
    let story = try await account.saveLink(
      try XCTUnwrap(URL(string: "https://quayside-review.example.com/essays/a")))
    account.scheduled?.cancel()
    XCTAssertEqual(story.title, Self.harbour)
  }

  func testPastedTextIsKeptUnderItsNewID() async throws {
    let article = try await account.keepText("Tea", ["Green tea.", "Black tea."])
    XCTAssertTrue(article.hasSuffix("articles"))
    XCTAssertEqual(calls.last?.path, "savedArticles:save")
    XCTAssertEqual(calls.last?.args["articleId"] as? String, article)
  }

  func testAPassageOpensWithItsStudy() async throws {
    let story = try await read("bible")
    XCTAssertEqual(story.scripture?.reference, "John 1:1-4")
    XCTAssertEqual(story.scripture?.translation, "web")
    XCTAssertEqual(story.studyVerses.map(\.label), ["1:1", "1:2", "1:3", "1:4"])
    XCTAssertEqual(story.remarks?.count, 1)
    XCTAssertEqual(
      PassageReference.cited(in: try XCTUnwrap(story.remarks?.first?.content)).map(\.key),
      ["PSA.23"])

    let desk = StudyDesk()
    await desk.load(story, account)
    let past = try XCTUnwrap(desk.past.first)
    XCTAssertEqual(past.selection.label, "John 1:1–2")
    XCTAssertTrue(past.detail.hasPrefix("Saved result"))
    await desk.findSource(story, account)
    let session = StudySession(past.id)
    await session.load(account)
    let study = try XCTUnwrap(session.study)
    XCTAssertEqual(desk.source, study.sourceHash)
    XCTAssertFalse(session.outdated(desk.source))
    XCTAssertFalse(session.running)

    let run = try XCTUnwrap(session.published)
    XCTAssertEqual(run.status, "complete")
    XCTAssertNil(run.omission)
    XCTAssertTrue(run.usesAquifer)
    XCTAssertEqual(run.coverage.count, 6)
    XCTAssertEqual(
      run.coverage.filter { $0.status == "findings" }.map(\.lens).contains("literary"), true)
    XCTAssertEqual(run.teaching?.title, "Two lines that belong together")
    XCTAssertEqual(run.teaching?.centralReading.evidenceIds, ["web-1"])
    XCTAssertEqual(run.contextSummary?.chapterRanges, ["JHN.1.1-JHN.1.6"])

    await session.loadResult(account)
    XCTAssertFalse(session.resultFailed)
    let finding = try XCTUnwrap(session.findings?.first)
    XCTAssertEqual(finding.method, "Literary shape")
    XCTAssertEqual(finding.observation, "The two lines share their first words.")
    XCTAssertEqual(finding.interpretations.map(\.evidenceIds), [["source-4"]])
    XCTAssertEqual(finding.relatedPassages.map(\.referenceKey), ["ROM.8.1"])
    XCTAssertNotNil(story.paragraph(ofVerse: finding.anchor.verseId))
    XCTAssertEqual(session.extraSources.map(\.label), ["World English Bible · Romans 8:2"])
    XCTAssertFalse(session.sources().contains { $0.title == "Saved source" })

    let proof: StudyEvidence? = try await account.query("scriptureStudy:evidence", [:])
    XCTAssertEqual(proof?.source.title, "World English Bible")
    XCTAssertEqual(proof?.source.rights, "Public domain")
    XCTAssertTrue(proof?.excerpt.contains("Invented line 1") == true)

    let questions = StudyQuestions(run: run.runId)
    await questions.load(account)
    XCTAssertEqual(questions.rows?.first?.status, "complete")
    XCTAssertEqual(questions.rows?.first?.answer?.evidenceCoverage, "in_saved_sources")
    XCTAssertEqual(questions.answered, 1)
    questions.draft = "And the third line?"
    await questions.ask(account)
    XCTAssertNil(questions.problem)
    XCTAssertEqual(questions.draft, "")
    try await account.send("scriptureStudyFollowUps:cancel", [:])
  }

  func testAStudyStartsStopsAndStartsAgain() async throws {
    let story = try await read("bible")
    let pair = try XCTUnwrap(StudySelection.suggested(in: story))
    let desk = StudyDesk()
    let id = await desk.start(
      try StudySelection(from: pair.first, to: pair.last, in: story), story, account)
    XCTAssertNil(desk.problem)
    let session = StudySession(try XCTUnwrap(id))
    XCTAssertEqual(sent("scriptureStudy:start").first?["sourceHash"] as? String, desk.source)
    await session.load(account)
    await session.refresh(account)
    XCTAssertFalse(session.refused)
    await session.remove(account)
    XCTAssertTrue(session.removed)
    try await account.send("scriptureStudy:cancel", [:])

    let margin = PausedMargin()
    await margin.load(story, account)
    XCTAssertEqual(margin.state, .none)
    try await account.send("bible:resumeAnnotations", [:])
  }

  func testPassagesAreKeptAndOpened() async throws {
    let keep = PassageKeep()
    await keep.keep("PSA.23", from: .annotation("a"), account)
    XCTAssertTrue(keep.kept)
    let shelf = SavedPassages()
    await shelf.load(Self.owner, from: account)
    XCTAssertNil(shelf.failure)
    let passage = try XCTUnwrap(shelf.items.first)
    XCTAssertEqual(passage.reference, "Psalms 23")
    XCTAssertEqual(passage.estimatedReadMinutes, 1)
    XCTAssertEqual(passage.origins.first?.sourceReference, "John 1:1-4")
    var opened: URL?
    await shelf.act(passage, removing: false, owner: Self.owner, using: account) { opened = $0 }
    XCTAssertEqual(opened?.lastPathComponent, try id("action actions/bible:openReading"))
    await shelf.act(passage, removing: true, owner: Self.owner, using: account) { _ in }
    XCTAssertNil(shelf.actionError)
    XCTAssertEqual(shelf.items, [])
  }

  func testWordsOpenInEnglishAndGreek() async throws {
    let lookup = WordLookup()
    await lookup.define("sill", account)
    XCTAssertEqual(lookup.localWord, "sill")
    XCTAssertFalse(lookup.localMeanings.isEmpty)
    await lookup.load("John 1:1", account)
    XCTAssertNil(lookup.problem)
    let verse = try XCTUnwrap(lookup.verse)
    XCTAssertEqual(verse.language, "Greek")
    XCTAssertFalse(verse.rightToLeft)
    XCTAssertGreaterThan(verse.sources.count, 1)
    lookup.choose(0)
    let word = try XCTUnwrap(lookup.word)
    XCTAssertEqual(verse.entries(for: word).first?.definition, "λόγος A word (invented entry).")
    XCTAssertEqual(verse.occurrences(of: word).first?.references, ["JHN.1.2"])
    await lookup.explain(account)
    XCTAssertEqual(lookup.explanation, "Here the word names what was there at the start.")
  }

  func testSavedWebEditionKeepsItsReferenceWithoutFetchingThatText() async throws {
    var story = try await read("bible")
    story.scripture?.displayVersionId = 111
    let display = EditionDisplay()
    display.comparing = 113
    await display.show(story, with: account)
    XCTAssertNil(display.primary)
    XCTAssertNil(display.other)
    XCTAssertNil(display.problem)
    XCTAssertNil(story.scripture?.mobileEdition)
    XCTAssertEqual(story.scripture?.displayVersionId, 111)
    XCTAssertFalse(story.studyVerses.isEmpty)
    story.scripture?.displayVersionId = 2692
    XCTAssertEqual(story.scripture?.mobileEdition, 2692)
  }

  func testAnotherEditionOpensBesideTheStudyText() async throws {
    let story = try await read("bible")
    let items: [BibleEdition] = try await account.invoke("action", "actions/bible:catalogue", [:])
    let edition = try XCTUnwrap(BibleEdition.available(items).first)
    XCTAssertEqual(edition.shortName, "BSB")
    let display = EditionDisplay()
    display.comparing = edition.id
    let show = Task { await display.show(story, with: account) }
    for _ in 0..<200 where display.other == nil { try await Task.sleep(for: .milliseconds(5)) }
    show.cancel()
    await show.value
    XCTAssertNil(display.problem)
    XCTAssertEqual(display.other?.title, "Berean Standard Bible")
    let first = try XCTUnwrap(story.studyVerses.first?.paragraph)
    XCTAssertEqual(display.beside[first]?.notes, ["A note from the comparison edition."])
    XCTAssertFalse(story.paragraphs[first].contains("A note from the comparison edition."))
    XCTAssertEqual(display.other?.publisherUrl, "https://www.bible.com/versions/3034")
    XCTAssertEqual(display.beside.keys.sorted(), story.studyVerses.map(\.paragraph))
    let active: String? = try await account.query("bible:activeLicensedReading")
    XCTAssertNotNil(active.flatMap(UUID.init))
  }

  func testTheReadingRoomShowsEveryReport() async throws {
    func fetch<T: Decodable>(_ path: String) async throws -> T {
      let load = RoomLoad<T>()
      await load.fetch { try await account.query(path) }
      XCTAssertNil(load.failure, path)
      return try XCTUnwrap(load.value)
    }
    let time: RoomTime = try await fetch("stats:readingRoom")
    XCTAssertEqual(time.readingDays, 4)
    XCTAssertEqual(time.heat.count, 168)
    XCTAssertEqual(time.heat[103], 9.4)
    XCTAssertEqual(time.weekday.short, 3)
    XCTAssertEqual(time.feeds.map(\.title), ["Many Posts Daily"])
    XCTAssertTrue(ReadingWords.sentence(time, .thirty).contains("31 minutes"))
    let pages: RoomPages = try await fetch("readingPages:overview")
    XCTAssertEqual(pages.summary("2026-05-05"), "4.3 of 1 · Reached")
    XCTAssertEqual(pages.current.goalWords, 300)
    XCTAssertEqual(pages.days(.month).count, 13)
    let habits: RoomHabits = try await fetch("readingHabits:readingHabits")
    XCTAssertEqual(habits.timesChosen.map(\.minutes), [10])
    XCTAssertEqual([habits.finishes, habits.leftUnfinished], [2, 3])
    let topics: [RoomTopic] = try await fetch("stats:readingTopics")
    XCTAssertEqual(topics.map(\.minutes), [27.6, 23.7, 14.3, 3.7])
    let merges: [RoomMerge] = try await fetch("tagMerge:pending")
    XCTAssertEqual(merges.first?.from, "metrics")
    XCTAssertEqual(merges.first?.into, "measurement")
    let linger: RoomLinger = try await fetch("readingHabits:readingLinger")
    XCTAssertEqual(linger.topics.map(\.secondsPerParagraph), [24.9, 24.9, 24.9])
    let activity: RoomActivity = try await fetch("stats:readingEngagement")
    XCTAssertEqual(activity.articles.map(\.title), [Self.harbour, Self.lanterns, Self.valley])
    XCTAssertEqual(activity.articles.map(\.personalMarksPerThousandWords), [1, 2.1, 1.4])

    let words: RoomWords = try await fetch("dictionary:summary")
    XCTAssertEqual(words.total, 2)
    XCTAssertEqual(words.letters.filter(\.hasWords).map(\.letter), ["B", "S"])
    let count: RoomWords.Count = try await fetch("dictionary:monthCount")
    XCTAssertEqual(count.count, 2)
    let heads: RoomWords.Index = try await fetch("dictionary:headwords")
    XCTAssertEqual(heads.page.map(\.wordKey), ["barge", "sill"])
    XCTAssertEqual(heads.page.map(\.occurrences), [1, 2])
    let senses: RoomWords.Page = try await fetch("dictionary:senses")
    XCTAssertEqual(
      senses.page.map(\.sense),
      ["The raised floor at the gate of a lock.", "The lowest part of a lock entrance."])
    let page: RoomWords.Page = try await fetch("dictionary:page")
    XCTAssertEqual(page.page.filter { $0.matches("barge") }.first?.place?.paragraph, 4)
    for path in [
      "dictionary:preparePage", "readingPages:setGoal", "tagMerge:accept", "tagMerge:keepBoth",
    ] { try await account.send(path, [:]) }
  }

  func testTodaysPagesAndTheGoal() async throws {
    let board = DisplayBoard()
    await board.load(account)
    XCTAssertFalse(board.failed)
    XCTAssertEqual(board.time?.activeTimeMs, 1_875_000)
    XCTAssertEqual(board.goalLine, "Preparing today’s goal…")
    XCTAssertEqual(board.week.map(\.tracked), [true, true, true, true, true, true, true])
    let celebration = PageCelebration()
    await celebration.check(account)
    XCTAssertFalse(celebration.failed)
    XCTAssertEqual(sent("readingPages:initializeDay").count, 1)
    let claimed: Bool? = try await account.mutate("readingPages:claimCelebration", [:])
    XCTAssertEqual(claimed, true)
  }

  func testVoiceServicesConnectWithPermissionAndReceiveTheSample() async throws {
    let services = VoiceServices()
    await services.load(account)
    let list = try XCTUnwrap(services.list)
    XCTAssertTrue(list.providers.contains("xai"))
    XCTAssertEqual(list.saved.first?.last4, "47VS")
    let sample = try await services.connect(
      "xai", key: "sample", base: "", model: "", voice: "", account: account)
    XCTAssertTrue(sample.starts(with: [73, 68, 51]))
    let request = try XCTUnwrap(sent("speechConnections:connect").first)
    XCTAssertEqual(request["allowProcessing"] as? Bool, true)
    XCTAssertNil(request["config"])
    try await services.remove("xai", account)
    XCTAssertEqual(sent("speechConnections:remove").first?["provider"] as? String, "xai")
  }

  func testSettingsLoad() async throws {
    let reader: ReaderIdentity = try await account.query("auth:currentReader")
    XCTAssertEqual(
      reader, ReaderIdentity(email: "owner@example.com", name: "Owner fixture", isOwner: true))
    let models: ModelCatalogue = try await account.query("userSettings:getModels")
    XCTAssertEqual(Set(models.selected.keys), ["annotations", "quick", "deep"])
    for choice in models.selected.values {
      XCTAssertTrue(models.available.contains { $0.id == choice })
    }
    XCTAssertEqual(models.panels?.count, 1)
    XCTAssertFalse(models.council)
    let voices: VoiceCatalogue = try await account.query("userSettings:getSpeechVoice")
    XCTAssertEqual(voices.current?.name, "Kokoro · Heart")
    let choice = VoiceChoice(voices)
    let chosen = await choice.choose(try XCTUnwrap(voices.voices.last?.id), account)
    XCTAssertTrue(chosen)
    let bible: ScripturePreferences = try await account.query("bible:preferences")
    XCTAssertEqual([bible.translation, bible.scope], ["web", "mixed"])
    let editions: [ScripturePreferences.Translation] = try await account.query("bible:translations")
    XCTAssertEqual(editions.filter(\.available).map(\.code), ["niv", "nasb", "web"])
    let sources = DeskSources()
    await sources.load(account)
    XCTAssertTrue(sources.enabled)
    XCTAssertEqual(sources.scope, .mixed)
    await sources.choose(.bible, account)
    XCTAssertNil(sources.refused)
    for path in ["userSettings:setModel", "account:deleteMine"] {
      try await account.send(path, [:])
    }
  }

  func testKeysAndAppsLoad() async throws {
    let keys = ProviderKeyring()
    await keys.load(account)
    XCTAssertEqual(keys.ending("openrouter"), "7Qx2")
    XCTAssertNil(keys.ending("openai"))
    let provider = ProviderKeyring.providers[0]
    let saved = await keys.save("key", for: provider, account)
    XCTAssertTrue(saved)
    let removed = await keys.remove(provider, account)
    XCTAssertTrue(removed)
    XCTAssertEqual(keys.saved, [])

    let apps = AppTokens()
    await apps.load(account)
    XCTAssertEqual(apps.tokens.map(\.name), ["Laptop", "Old tablet"])
    let made = await apps.create("Laptop", account)
    XCTAssertTrue(made)
    XCTAssertTrue(apps.created?.token.hasPrefix("mrg_") == true)
    await apps.revoke(try XCTUnwrap(apps.tokens.first), account)
    XCTAssertEqual(apps.tokens.map(\.name), ["Old tablet"])
  }

  func testTheOwnerSeesWhoIsWaitingAndReading() async throws {
    let access = ReaderAccess()
    await access.load(account)
    XCTAssertNil(access.failure)
    XCTAssertEqual(access.pending.map(\.name), ["Sample Reader Three"])
    XCTAssertEqual(access.pending.first?.note, "I keep a notebook beside every gauge I own.")
    XCTAssertEqual(access.recent.map(\.status), ["approved", "approved", "declined"])
    XCTAssertTrue(access.recent.allSatisfy { $0.decidedAt != nil })
    XCTAssertEqual(access.invites.map(\.email), ["four@example.com", "one@example.com"])
    XCTAssertEqual(access.people.map(\.title), ["Sample Guest", "Sample Paused Reader"])
    XCTAssertEqual(access.people.map(\.active), [true, false])
    await access.approve(try XCTUnwrap(access.pending.first), account)
    XCTAssertEqual(access.link?.email, "one@example.com")
    XCTAssertEqual(access.link?.url.fragment()?.hasPrefix("invite="), true)
    await access.decline(try XCTUnwrap(access.pending.first), account)
    await access.revoke(try XCTUnwrap(access.invites.first), account)
    await access.allow(false, try XCTUnwrap(access.people.first), account)
    XCTAssertNil(access.problem)

    let duties = OwnerDuties()
    await duties.load(account)
    XCTAssertEqual(duties.badge, "1 waiting")
    XCTAssertTrue(duties.unfinished)
    let steps = OwnerSteps()
    await steps.load(account)
    XCTAssertEqual(steps.step, .library)
    await steps.begin(account)
    await steps.reviewed(account)
    await steps.finish(account)
    XCTAssertNil(steps.problem)
  }

  func testFeedsAndReadwiseLoad() async throws {
    let model = FeedSubscriptions(account: account, owner: Self.owner)
    await model.refresh()
    XCTAssertNil(model.refreshFailure)
    let feeds = try XCTUnwrap(model.feeds)
    XCTAssertEqual(feeds.map(\.title), ["Tide Words", "Many Posts Daily", "Quiet Press"])
    XCTAssertEqual(feeds.map(\.articleCount), [3, 16, 1])
    XCTAssertEqual(feeds.last?.lastError, "The feed answered with an error (503)")
    XCTAssertEqual(model.status?.active, true)
    XCTAssertEqual(model.suggestions.map(\.feedId), [feeds[1].id])
    XCTAssertEqual(model.suggestions.first?.offered, 16)
    XCTAssertEqual(model.readwise?.last4, "oken")
    XCTAssertEqual(model.readwise?.pendingAnnotations, 9)

    let health: SourceHealth = try await account.query("feedStatus:status")
    XCTAssertEqual(
      SourceHealth.report(health, model.readwise),
      SourceHealth.Report(line: "“Quiet Press” couldn’t be fetched.", failed: true))
    variant = "synced"
    let synced: FeedReadwise = try await account.query("readwise:status")
    let well = SourceHealth(ready: true, total: 3, failed: 0, failingTitle: nil)
    XCTAssertEqual(
      SourceHealth.report(well, synced, now: Date(timeIntervalSince1970: 1_778_659_230)).line,
      "Readwise synced just now · 3 sources")

    let preview: FeedPreview? = try await account.query("feeds:removalPreview", [:])
    XCTAssertEqual(preview.map { [$0.total, $0.unread, $0.all, $0.allInReader] }, [3, 1, 3, 0])
    await model.connectReadwise("token")
    XCTAssertEqual(model.message, "Readwise connected. Your first sync is starting.")
    await model.sync()
    XCTAssertEqual(model.message, "Readwise sync requested.")
    await model.disconnectReadwise()
    XCTAssertEqual(model.message, "Readwise disconnected.")
    await model.check()
    XCTAssertNil(model.failure)

    let addresses = [
      "https://tidewords.example.com/feed.xml", "https://manyposts.example.com/rss",
      "https://quietpress.example.com/atom.xml", "https://tidewords.example.com/feed.xml",
      "not a feed",
    ]
    let batch = FeedImport(
      entries: addresses.map { FeedEntry(url: $0, title: "") }, owner: Self.owner)
    try await batch.resume(using: account)
    XCTAssertTrue(batch.complete)
    XCTAssertEqual(
      batch.outcomes.map(\.status), [.created, .created, .created, .duplicate, .invalid])
    XCTAssertEqual(batch.outcomes.last?.message, "Feed URL must be HTTP or HTTPS")
    for path in ["feeds:remove", "feeds:toggleActive", "feedSuggestions:keep"] {
      try await account.send(path, [:])
    }
    let catchUp: CatchUp? = try await account.query("catchUp:status")
    XCTAssertEqual(catchUp?.line, "Catching up on what was saved without a key…")
  }

  func testDeletingTheArticleSaysWhatGoesAndRemovesItsCopy() async throws {
    let story = try await read()
    let article = try XCTUnwrap(story.sync?.article)
    let preview: DeletionPreview? = try await account.query(
      "articles:deletionPreview", ["articleId": article])
    XCTAssertEqual(
      preview?.marks(unsent: 0), "This also deletes 2 highlights, 2 notes, 3 saved answers and 1 reflection.")
    XCTAssertNil(preview?.sources)
    try await account.delete(article)
    XCTAssertEqual(sent("articles:remove").map { $0["articleId"] as? String }, [article])
    XCTAssertEqual(library.stories, [])
    XCTAssertEqual(account.deletedArticles, [article])
  }

  func testAnUploadedBookReachesTheDesk() async throws {
    let desk = DeskImport()
    await desk.load(account)
    let item = try XCTUnwrap(desk.latest)
    XCTAssertEqual(item.title, Self.valley)
    XCTAssertEqual(item.kind, "EPUB")
    XCTAssertEqual(item.minutes, 12)
    XCTAssertEqual(item.firstUnitTitle, "Leaving the valley")
    XCTAssertFalse(item.reading)
    await desk.save(account)
    XCTAssertTrue(desk.saved)
    await desk.dismiss(account)
    XCTAssertNil(desk.latest)

    let file = folder.appending(path: "the-unmarked-valley.epub")
    try Data("book".utf8).write(to: file)
    let upload = BookUpload(file: file, pause: .milliseconds(1)) { request, _ in
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      return (Data(#"{"storageId":"file"}"#.utf8), response)
    }
    try await upload.run(account)
    XCTAssertEqual(
      upload.stage, .ready(article: try XCTUnwrap(item.articleId), title: Self.valley))
    await upload.clear(account)
  }

  func testTheAccountVoiceSpeaks() async throws {
    let story = try await read()
    let speech = try XCTUnwrap(AccountSpeech(story: story, account: account))
    let audio = try await speech.load()
    speech.cancel()
    XCTAssertEqual(audio.prefix(3), Data("ID3".utf8))
    XCTAssertEqual(
      sent("speech:clip").first?["voice"] as? String, "openrouter:hexgrad/kokoro-82m#af_heart")
  }
}
