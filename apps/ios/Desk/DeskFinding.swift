import Foundation

enum DeskScope: String, CaseIterable, Identifiable, Sendable {
  case articles, mixed, bible

  var id: Self { self }
  var label: String {
    switch self {
    case .articles: "Articles only"
    case .mixed: "Articles and Bible"
    case .bible: "Bible only"
    }
  }
}

struct DeskNote: Decodable, Equatable, Sendable, Identifiable {
  let kind: String
  let id: String
  let articleId: String
  let articleTitle: String
  let text: String
  let quote: String
  var paragraphIndex: Double?
  var unitIndex: Double?

  var caption: String { (kind == "note" ? "Note" : "Highlight") + " · " + articleTitle }
  var url: URL {
    Notebook.Place(
      article: articleId, quote: quote, paragraph: paragraphIndex.map { Int($0) },
      unit: unitIndex.map { Int($0) }, note: kind == "note" ? id : nil
    ).url
  }
}

struct DeskFindings: Equatable, Sendable {
  enum Step: Sendable { case articles, passages, notes, reasons }

  var quick = [AccountCard]()
  var ranked = [AccountCard]()
  var passages = [AccountCard]()
  var reasons = [String: String]()
  var notes = [DeskNote]()
  var direct = false
  var steps = Set<Step>()
  var trouble: String?

  var searching: Bool { steps.contains(.articles) || steps.contains(.passages) }

  var articles: [AccountCard] {
    var ids = Set<String>()
    var pages = Set<URL>()
    return (quick + ranked).compactMap { card in
      guard ids.insert(card.key).inserted else { return nil }
      if let url = card.url, !pages.insert(url.secured).inserted { return nil }
      return reasons[card.article].map(card.because) ?? card
    }
  }

  func cards(for time: DeskTime?) -> [AccountCard] {
    let fitting = { (card: AccountCard) in
      guard let time else { return true }
      return card.minutes.map(time.fits) ?? false
    }
    let articles = articles.filter(fitting)
    let passages = direct ? passages : passages.filter(fitting)
    return (0..<max(articles.count, passages.count)).flatMap { index in
      [articles, passages].compactMap { $0.indices.contains(index) ? $0[index] : nil }
    }
  }

  var shortest: AccountCard? {
    (articles + passages).filter { $0.minutes != nil }
      .min { ($0.minutes ?? .max) < ($1.minutes ?? .max) }?.longer
  }
}

struct DeskMatch: Decodable, Sendable {
  let articleId: String
  let title: String
  let author: String?
  let source: String?
  let url: String?
  let minutes: Double?
  let status: String

  func names(_ topic: String) -> Bool {
    let typed = Self.words(topic).filter { $0.count > 2 }
    let title = Self.words(self.title)
    return !typed.isEmpty
      && typed.allSatisfy { word in title.contains { $0.hasPrefix(word) } }
  }

  func card(reason: String) -> AccountCard? {
    guard status != "Finished" else { return nil }
    let link = AccountCard.link(url)
    return AccountCard(
      article: articleId, unit: nil, title: title, url: link,
      source: AccountCard.source(author: author ?? source, url: link),
      minutes: minutes.map { Int($0.rounded(.up)) }, progress: nil, role: .topic, reason: reason,
      deferred: false)
  }

  private static func words(_ text: String) -> [Substring] {
    text.lowercased().split { !$0.isLetter && !$0.isNumber }
  }
}

struct DeskPassages: Decodable, Sendable {
  struct Passage: Decodable, Sendable {
    let reference: String
    let minutes: Double
    let reason: String

    var card: AccountCard {
      .passage(reference, minutes: Int(minutes.rounded(.up)), reason: reason)
    }
  }
  let passages: [Passage]
}

@MainActor enum DeskFinder {
  private struct Ranking: Decodable { let matches: [DeskMatch] }
  private struct Reasons: Decodable {
    struct Reason: Decodable {
      let articleId: String
      let reason: String?
    }
    let matches: [Reason]
  }

  static func begin(_ ask: AccountAsk, from source: any DeskSource) async throws -> DeskFindings {
    var found = DeskFindings()
    guard ask.topic.count > 1 else { return found }
    if ask.scope != .articles, let place = BibleReference(ask.topic) {
      found.direct = true
      found.passages = [
        .passage(place.reference, minutes: place.minutes, reason: "Open this Bible passage.")
      ]
      return found
    }
    let exact = (source as? AccountReader)?.deviceAnswers == true
    if !exact && ask.scope != .articles { found.steps.insert(.passages) }
    guard ask.scope != .bible else { return found }
    found.steps.formUnion(exact ? [.notes] : [.articles, .notes, .reasons])
    async let named: [DeskMatch] = source.query("titleSearch:matchTitles", ["query": ask.topic])
    async let mentioned: [DeskMatch] = source.query("titleSearch:matchText", ["query": ask.topic])
    let titled = try await named.filter { $0.names(ask.topic) }
      .compactMap { $0.card(reason: "Your topic is in the title.") }
    let texts = try await mentioned.compactMap {
      $0.card(reason: "Your topic comes up in the text.")
    }
    found.quick = titled + texts
    return found
  }

  static func take(
    _ step: DeskFindings.Step, _ ask: AccountAsk, from source: any DeskSource
  ) async -> (inout DeskFindings) -> Void {
    switch step {
    case .articles:
      do {
        let found: Ranking = try await source.invoke(
          "action", "library:find", ["question": ask.topic])
        let cards = found.matches.compactMap { $0.card(reason: "") }
        return { $0.ranked = cards }
      } catch {
        let trouble =
          (error as? Refusal)?.reason ?? "Your library search didn’t finish. Try again."
        return { $0.trouble = trouble }
      }
    case .passages:
      do {
        var args: [String: Any] = ["question": ask.topic]
        if let time = ask.time { args["minutes"] = time.rawValue }
        let found: DeskPassages = try await source.invoke(
          "action", "actions/bible:suggest", args)
        return { $0.passages = found.passages.map(\.card) }
      } catch {
        let trouble = (error as? Refusal)?.reason ?? "The Bible search didn’t finish. Try again."
        return { $0.trouble = trouble }
      }
    case .notes:
      let notes: [DeskNote]? = try? await source.query(
        "notesSearch:find", ["query": ask.topic])
      return { $0.notes = notes ?? [] }
    case .reasons:
      let found: Reasons? = try? await source.invoke(
        "action", "library:search", ["question": ask.topic])
      let reasons = (found?.matches ?? []).compactMap { match in
        match.reason.flatMap { $0.trimmed.isEmpty ? nil : (match.articleId, $0) }
      }
      return {
        $0.reasons = Dictionary(reasons, uniquingKeysWith: { first, _ in first })
      }
    }
  }
}
