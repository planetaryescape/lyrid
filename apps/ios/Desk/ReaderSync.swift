import Foundation

struct ReaderSync: Codable, Equatable {
  var article: String
  var unit: Int?
  var unitKey: String?
  var notes: [Int: String] = [:]
  var sendingNotes: [Int: String]?
  var ignoreOldPlace: Bool?
  var resetFromFinishedAt: Double?
  var noteIDs: [Int: String] = [:]
  var marks: [Int: String] = [:]
  var ink: [UUID: PassageInk]?
  var sendingStroke: PassageInk?
  var answers: [Int: String] = [:]
  var answerIDs: [Int: String] = [:]
  var otherNotes: [Int: [String]] = [:]
  var otherMarks: Set<Int> = []
  var otherAnswers: [Int: [String]] = [:]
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

  func pending(_ story: Story) -> Bool {
    sendingNotes?.isEmpty == false || story.readingTimes?.isEmpty == false || notes != story.notes
      || story.dictionaryLookups?.isEmpty == false
      || sendingStroke != nil
      || (story.ink ?? [:]) != (ink ?? [:])
      || Set(marks.keys) != story.marks
      || favorite != story.favorite
      || saved != (story.saved ?? false) || finished != story.finished
      || position != story.position || reflection != story.reflection || rating != story.rating
      || answers != (story.keptAnswers ?? [:])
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
    struct Bible: Decodable { var displayVersionId: Int? }
    let bible: Bible?
  }
  var article: Content?
  var unitIndex: Int?
  var unitKey: String?
  var unitTitle: String?
  var isBook: Bool

  func download(for owner: String) throws -> Story {
    guard let article else { throw ReaderError.empty }
    guard article.bible?.displayVersionId == nil else { throw ReaderError.licensed }
    let lines = Story.paragraphs(
      html: article.contentHtml, text: article.content, title: article.title)
    guard !lines.isEmpty else { throw ReaderError.empty }
    let url = article.url.flatMap { URL(string: $0) }.flatMap {
      $0.isArticle && article.uploadedFileName == nil ? $0 : nil
    }
    let id = article._id + (unitIndex.map { "?unit=\($0)" } ?? "")
    var story = Story(
      title: article.title, url: url, paragraphs: lines, author: article.author,
      remoteID: id, accountID: owner, bookPart: unitTitle)
    story.finished = !isBook && article.finishedAt != nil
    story.sync = ReaderSync(
      article: article._id, unit: unitIndex, unitKey: unitKey, finished: story.finished)
    return story
  }
}

struct AccountNote: Decodable {
  let _id: String
  let selectedText: String
  let contentPlain: String
  let content: String?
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
  struct Turn: Decodable {
    let role: String
    let content: String
  }
  let _id: String
  let selection: String
  let paragraphIndex: Int?
  let turns: [Turn]
  let keptAt: Double?
}

struct AccountRemark: Decodable {
  let anchorText: String
  let content: String
  let wasDismissed: Bool?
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
}

extension Story {
  func anchor(_ text: String, at hint: Int? = nil) -> Int? {
    let target = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard !target.isEmpty else { return nil }
    if let hint, paragraphs.indices.contains(hint),
      PassageInk.selection(target, in: paragraphs[hint]) != nil
    {
      return hint
    }
    if let exact = paragraphs.firstIndex(of: target) { return exact }
    return paragraphs.firstIndex {
      $0.split(whereSeparator: \.isWhitespace).joined(separator: " ").contains(target)
    }
  }
}

extension AccountReader {
  func readArticle(_ articleID: String, unit: Int? = nil) async throws -> Story {
    guard let owner, let library else { throw ReaderError.login }
    let scope = ReaderSync(article: articleID, unit: unit).scope
    let response: AccountArticle? = try await query("readerBootstrap:get", scope)
    guard let response, response.article?._id == articleID,
      unit == nil || unit == response.unitIndex
    else { throw ReaderError.empty }
    let copy = try await Task.detached { try response.download(for: owner) }.value
    try Task.checkCancellation()
    guard self.owner == owner else { throw ReaderError.login }
    let prior = library.stories.first { $0.remoteID == copy.remoteID && $0.accountID == owner }
    if let prior, prior.sync?.unitKey != copy.sync?.unitKey {
      throw ReaderError.changed
    }
    if prior == nil { try library.add(copy) }
    let id = prior?.id ?? copy.id
    do {
      try await reconcile(id, refresh: true, bootstrap: response)
      lastRefresh = (id, Date())
    } catch is CancellationError {
      throw CancellationError()
    } catch { syncIssue = error.localizedDescription }
    guard self.owner == owner, let story = library.stories.first(where: { $0.id == id })
    else { throw ReaderError.login }
    return story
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
    let work = library.stories.filter { $0.accountID == owner && $0.sync?.pending($0) == true }.map(
      \.id)
    var issue: String?
    for id in work {
      guard self.owner == owner, !Task.isCancelled else { return }
      do { try await reconcile(id, refresh: false) } catch { issue = error.localizedDescription }
    }
    if !work.isEmpty { syncIssue = issue }
  }
}
