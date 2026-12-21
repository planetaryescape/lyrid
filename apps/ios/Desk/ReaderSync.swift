import Foundation

struct ReaderSync: Codable, Equatable {
  struct QueuedReply: Codable, Equatable, Identifiable {
    let id: UUID
    let annotationId: String
    let anchorText: String
    let words: String
    let createdAt: Double
  }

  var article: String
  var unit: Int?
  var unitKey: String?
  var notes: [Int: String] = [:]
  var sendingNotes: [Int: String]?
  var noteKeys: [Int: UUID]?
  var noteTries: [Int: [String]]?
  var markKeys: [Int: UUID]?
  var ignoreOldPlace: Bool?
  var resetFromFinishedAt: Double?
  var writer: UUID?
  var noteIDs: [Int: String] = [:]
  var marks: [Int: String] = [:]
  var ink: [UUID: PassageInk]?
  var sendingStroke: PassageInk?
  var answers: [Int: String] = [:]
  var answerIDs: [Int: String] = [:]
  var noteRows: [AccountNote]?
  var hiddenRemarks: [String]?
  var queuedReplies: [QueuedReply]?
  var otherMarks: Set<Int> = []
  var droppedThreads: [String]?
  var impressions: [String]?
  var response: String?
  var favorite = false
  var saved = false
  var finished = false
  var reflection: String?
  var rating: Int?
  var position = 0
  var visit = UUID()
  var started = Date()
  var scope: [String: Any] {
    var result: [String: Any] = ["articleId": article]
    if let unit { result["unitIndex"] = unit }
    return result
  }

  mutating func settleNote(_ index: Int) {
    noteKeys?[index] = nil
    noteTries?[index] = nil
  }

  func pending(_ story: Story) -> Bool {
    sendingNotes?.isEmpty == false || story.readingTimes?.isEmpty == false || notes != story.notes
      || story.dictionaryLookups?.contains { $0.localOnly != true } == true
      || sendingStroke != nil
      || (story.ink ?? [:]) != (ink ?? [:])
      || Set(marks.keys) != story.marks
      || favorite != story.favorite
      || saved != (story.saved ?? false) || finished != story.finished
      || position != story.position || reflection != story.reflection || rating != story.rating
      || answers != (story.keptAnswers ?? [:])
      || (impressions ?? []) != (story.impressions ?? []) || response != story.response
      || threadsWaiting(story) || hiddenRemarks?.isEmpty == false
      || queuedReplies?.isEmpty == false
  }
}

extension ReaderSync {
  func threadsWaiting(_ story: Story) -> Bool {
    droppedThreads?.isEmpty == false
      || story.keptThreads.contains { $0.localOnly != true && $0.dirty }
  }
}

struct AccountArticle: Decodable {
  struct Content: Decodable {
    let _id: String
    let title: String
    let author: String?
    let url: String?
    let content: String?
    let contentHtml: String?
    let finishedAt: Double?
    let uploadedFileName: String?
    let bible: Scripture?
    let annotationStatus: String?
    let skipReason: String?
  }
  var article: Content?
  var unitIndex: Int?
  var unitKey: String?
  var unitTitle: String?
  var isBook: Bool
  var feed: StoryFeed?

  var margin: MarginState? {
    article?.annotationStatus.map { MarginState(status: $0, reason: article?.skipReason) }
  }

  func download(for owner: String) throws -> Story {
    guard let article else { throw ReaderError.empty }
    let text = Story.paragraphs(
      html: article.contentHtml, text: article.content, title: article.title,
      base: article.url.flatMap { URL(string: $0) })
    guard !text.lines.isEmpty else { throw ReaderError.empty }
    let url = article.url.flatMap { URL(string: $0) }.flatMap {
      $0.isArticle && article.uploadedFileName == nil ? $0 : nil
    }
    let id = article._id + (unitIndex.map { "?unit=\($0)" } ?? "")
    var story = Story(
      title: article.title, url: url, paragraphs: text.lines, author: article.author,
      remoteID: id, accountID: owner, bookPart: unitTitle)
    story.looks = text.looks
    story.scripture = article.bible
    story.feed = feed
    story.margin = margin
    story.finished = !isBook && article.finishedAt != nil
    story.sync = ReaderSync(
      article: article._id, unit: unitIndex, unitKey: unitKey, finished: story.finished)
    return story
  }
}

struct AccountNote: Codable, Equatable {
  let _id: String
  var selectedText: String
  var contentPlain: String
  var content: String?
  var annotationId: String?
  var createdAt: Double?
  var clientKey: String?
  var paragraphIndex: Int?
  var occurrence: Int?
  var highlightId: String?
}

struct AccountMark: Decodable {
  let _id: String
  let text: String
  let paragraphIndex: Int?
  let kind: String
  var color: String?
  var source: String?
  var occurrence: Int?
  var clientKey: String?
}

struct AccountAnswer: Decodable {
  let _id: String
  let selection: String
  let paragraphIndex: Int?
  let turns: [AnswerThread.Turn]
  let keptAt: Double?
  let answerId: String?
  let mode: String?
  let question: String?
  let model: String?
  let modelName: String?
  let paragraphEnd: Int?
  let summaryDefinition: Bool?
  let annotation: MarginKind?

  func thread(in story: Story) -> AnswerThread {
    let mode = mode.flatMap(AnswerThread.Mode.init) ?? .ask
    let hint = story.native(paragraphIndex)
    let unplaced = mode == .article || (mode == .define && hint == nil)
    return AnswerThread(
      id: answerId ?? _id, remoteID: _id, mode: mode, annotation: annotation, selection: selection,
      question: question,
      paragraph: unplaced ? nil : story.anchor(selection, at: hint) ?? hint,
      paragraphEnd: paragraphEnd.flatMap { story.native($0) }, inSummary: summaryDefinition,
      turns: turns, model: model, modelName: modelName,
      onDevice: model == "device:ios" || model == "device:browser"
        || model == "Lyrid for iOS" || model == "Marginalia for iOS",
      kept: keptAt != nil)
  }
}

struct AccountRemark: Decodable {
  let _id: String
  let type: String
  let fallacyName: String?
  let articleRefId: String?
  let anchorText: String
  let content: String
  let notePath: String?
  let noteExcerpt: String?
  let wasDismissed: Bool?

  func annotation(in story: Story) -> Annotation? {
    guard wasDismissed != true, let paragraph = story.anchor(anchorText) else { return nil }
    return Annotation(
      id: _id, type: type, fallacyName: fallacyName, articleRefId: articleRefId,
      anchorText: anchorText, content: content, notePath: notePath, noteExcerpt: noteExcerpt,
      paragraph: paragraph)
  }
}

struct AccountPlace: Decodable {
  var finishedThrough: Int?
  var percent: Double?
  var paragraphIndex: Int?
  var unit: Int?
  var scroll: Double?
  var paragraph: Int?

  func location(unit target: Int?, count: Int) -> Int {
    guard count > 0, target == unit else { return 0 }
    if let index = paragraphIndex ?? paragraph, (0..<count).contains(index) { return index }
    let proportion = min(100, max(0, percent ?? scroll ?? 0)) / 100
    return min(count - 1, Int(proportion * Double(count)))
  }
}

struct AccountImpression: Decodable {
  let note: String?
  let rating: Int?
  let tags: [String]?
}

extension Story {
  func anchor(_ text: String, at hint: Int? = nil) -> Int? {
    if let place = place(of: text, at: hint) { return place }
    guard let first = text.split(whereSeparator: \.isNewline).first.map(String.init), first != text
    else { return nil }
    return anchor(first, at: hint)
  }

  func place(of text: String, at hint: Int? = nil) -> Int? {
    let target = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard !target.isEmpty else { return nil }
    if let hint, paragraphs.indices.contains(hint),
      PassageInk.selection(target, in: paragraphs[hint]) != nil
    {
      return hint
    }
    if let exact = paragraphs.firstIndex(of: target) { return exact }
    let whole = paragraphs.firstIndex {
      $0.split(whereSeparator: \.isWhitespace).joined(separator: " ").contains(target)
    }
    return whole ?? span(of: text, near: hint)?.start
  }

  func holdingOnlyItsOwnWords() -> Story {
    guard scripture != nil, let rows = sync?.noteRows else { return self }
    var copy = self
    copy.sync?.noteRows = rows.map { row in
      guard !row.selectedText.isEmpty, place(of: row.selectedText) == nil else { return row }
      var row = row
      row.selectedText = ""
      return row
    }
    return copy
  }

  func place(of note: AccountNote) -> Int? {
    guard !note.selectedText.isEmpty else { return nil }
    if let id = note.highlightId, let mark = ink?.values.first(where: { $0.remote == id }),
      paragraphs.indices.contains(mark.paragraph)
    {
      return mark.paragraph
    }
    return anchor(note.selectedText, at: native(note.paragraphIndex))
  }

  func accountNotes(at index: Int) -> [AccountNote] {
    (sync?.noteRows ?? []).filter {
      $0.annotationId == nil && place(of: $0) == index
    }
  }

  var articleNotes: [AccountNote] {
    (sync?.noteRows ?? []).filter {
      $0.annotationId == nil && place(of: $0) == nil
    }
  }

  mutating func queueHide(remark id: String) {
    remarks?.removeAll { $0.id == id }
    guard sync != nil else { return }
    var list = sync?.hiddenRemarks ?? []
    if !list.contains(id) { list.append(id) }
    sync?.hiddenRemarks = list
  }

  @discardableResult
  mutating func queueReply(_ words: String, on remark: Annotation) -> ReaderSync.QueuedReply {
    let item = ReaderSync.QueuedReply(
      id: UUID(), annotationId: remark.id, anchorText: remark.anchorText, words: words,
      createdAt: Date().timeIntervalSince1970 * 1000)
    var list = sync?.queuedReplies ?? []
    list.append(item)
    sync?.queuedReplies = list
    return item
  }

  mutating func removeQueuedReply(_ id: UUID) {
    sync?.queuedReplies?.removeAll { $0.id == id }
    if sync?.queuedReplies?.isEmpty == true { sync?.queuedReplies = nil }
  }

  func queuedReplies(for annotationId: String) -> [ReaderSync.QueuedReply] {
    (sync?.queuedReplies ?? []).filter { $0.annotationId == annotationId }
  }
}

extension AccountReader {
  func readArticle(_ articleID: String, unit: Int? = nil) async throws -> Story {
    let (id, response) = try await bring(articleID, unit: unit)
    guard let owner, let library else { throw ReaderError.login }
    do {
      try await reconcile(id, refresh: true, bootstrap: response)
      lastRefresh = (id, Date())
    } catch is CancellationError {
      throw CancellationError()
    } catch { syncIssue = error.plain }
    guard self.owner == owner, let story = library.stories.first(where: { $0.id == id })
    else { throw ReaderError.login }
    return story
  }

  func bring(_ articleID: String, unit: Int?, automatic: Bool = false) async throws -> (
    id: UUID, response: AccountArticle
  ) {
    guard let owner, let library else { throw ReaderError.login }
    let scope = ReaderSync(article: articleID, unit: unit).scope
    let answer: AccountArticle? = try await query("readerBootstrap:get", scope)
    guard let response = answer else { throw ReaderError.gone }
    guard response.article?._id == articleID,
      unit == nil || unit == response.unitIndex
    else { throw ReaderError.empty }
    if automatic, response.isBook != (unit != nil) || response.article?.bible?.licensed == true {
      throw ReaderError.empty
    }
    let copy = try await Task.detached { try response.download(for: owner) }.value
    try Task.checkCancellation()
    guard self.owner == owner else { throw ReaderError.login }
    let held = library.stories.firstIndex {
      $0.remoteID == copy.remoteID && $0.accountID == owner
    }
    guard let held else {
      if automatic {
        guard library.activeAccount == owner else { throw ReaderError.login }
        var copy = copy
        copy.stamp = OfflineStamp(automatic: true)
        library.stories.insert(copy, at: 0)
      } else {
        try library.add(copy)
      }
      return (copy.id, response)
    }
    let prior = library.stories[held]
    let moved = prior.sync?.unitKey != copy.sync?.unitKey
    if automatic {
      guard !inFlight.contains(prior.id) else { throw ShelfAction.Busy() }
      if moved || prior.paragraphs != copy.paragraphs {
        guard !library.reading.contains(prior.id) else { throw ShelfAction.Busy() }
        if library.canRelease(prior) {
          library.stories[held] = copy.replacing(prior)
          return (prior.id, response)
        }
      }
    }
    if moved { throw ReaderError.changed }
    return (prior.id, response)
  }

  func queueSync() {
    guard owner != nil else { return }
    if syncing {
      anotherPass = true
      return
    }
    scheduled?.cancel()
    scheduled = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(950)) } catch { return }
      await self?.flush()
    }
  }

  func flush() async {
    guard let owner, let library else { return }
    if syncing {
      anotherPass = true
      return
    }
    syncing = true
    defer {
      syncing = false
      if anotherPass {
        anotherPass = false
        queueSync()
      }
    }
    let work = library.stories.filter {
      $0.accountID == owner && $0.sync?.pending($0) == true && !gone.contains($0.id)
    }.map(\.id)
    var issue: String?
    for id in work {
      guard self.owner == owner, !Task.isCancelled else { return }
      do { try await reconcile(id, refresh: false) } catch {
        let error = await explained(error, for: id)
        if error as? ReaderError == .gone { gone.insert(id) }
        issue = error.plain
      }
    }
    let left = await rejoin()
    syncIssue = issue ?? left
  }

  private func explained(_ error: Error, for id: UUID) async -> Error {
    guard error as? ReaderError == .service,
      let scope = library?.stories.first(where: { $0.id == id })?.sync?.scope
    else { return error }
    do { try await stillHeld(scope) } catch ReaderError.gone { return ReaderError.gone } catch {
    }
    return error
  }
}
