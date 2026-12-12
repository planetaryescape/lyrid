import Foundation
import OSLog
import Observation

@MainActor protocol DeskSource: AnyObject {
  var owner: String? { get }
  func query<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T
  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T
  func readArticle(_ articleID: String, unit: Int?) async throws -> Story
}

extension AccountReader: DeskSource {}

struct AccountCard: Equatable, Sendable {
  let article: String
  let unit: Int?
  let title: String
  let url: URL?
  let source: String
  let minutes: Int?
  let progress: Double?
  let role: DeskPick.Role
  let reason: String
  let deferred: Bool

  var key: String { article + (unit.map { "?unit=\($0)" } ?? "") }
}

struct AccountAsk: Equatable, Sendable {
  let owner: String
  let time: DeskTime?
  let topic: String
  let visit: Int

  var resting: Bool { time == nil && topic.isEmpty }
}

struct AccountDeal: Equatable, Sendable {
  enum Phase: Sendable { case idle, waiting, slow, ready, failed }

  var ask: AccountAsk?
  var phase = Phase.idle
  var cards: [AccountCard] = []
  var head = 0
  var shortest: AccountCard?
  var revisit: Revisit?
  var cursor: String?
  var more = false
  var stalled = false

  var loading: Bool { phase == .idle || phase == .waiting || phase == .slow }

  func covers(_ other: AccountAsk) -> Bool {
    guard let ask else { return false }
    return ask == other || (ask.owner == other.owner && ask.resting && other.resting)
  }
}

struct DeskOffer: Identifiable, Equatable, Sendable {
  let id: String
  let story: UUID?
  let card: AccountCard?
  let title: String
  let source: String
  let minutes: Int?
  let progress: Double
  let ahead: Bool
  let role: DeskPick.Role
  let reason: String

  init(_ pick: DeskPick, story: Story) {
    id = story.remoteID ?? story.id.uuidString
    self.story = story.id
    card = nil
    title = story.bookPart.map { "\(story.title) · \($0)" } ?? story.title
    source = story.source
    minutes = pick.minutes
    progress = Self.share(story)
    ahead = false
    role = pick.role
    reason = pick.reason
  }

  init(_ card: AccountCard, copy: Story?) {
    let local = copy.map(Self.share) ?? 0
    let remote = card.progress ?? 0
    id = card.key
    story = copy?.id
    self.card = card
    title = card.title
    source = card.progress == nil ? card.source : copy?.source ?? card.source
    ahead = remote > local + 0.05
    progress = max(local, remote)
    if let copy, copy.position > 0, !ahead {
      minutes = copy.remainingMinutes
    } else {
      minutes = card.minutes ?? (ahead ? nil : copy?.minutes)
    }
    role = card.role
    reason = card.reason
  }

  func matches(_ other: DeskOffer) -> Bool {
    id == other.id || (story != nil && story == other.story)
  }

  private static func share(_ story: Story) -> Double {
    min(1, max(0, Double(story.position) / Double(max(1, story.paragraphs.count))))
  }
}

struct DeskHand: Equatable, Sendable {
  let time: DeskTime?
  let topic: String
  let lastRead: String
  let offers: [DeskOffer]
  let longer: DeskOffer?
  let lead: Int

  init(
    stories: [Story], time: DeskTime? = nil, topic: String = "", lastRead: String = "",
    account: AccountDeal = AccountDeal(), lead: Int? = nil
  ) {
    let local = DeskDeck(stories: stories, time: time, topic: topic, lastRead: lastRead)
    let byID = Dictionary(stories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let byKey = Dictionary(grouping: stories.filter { $0.remoteID != nil }) { $0.remoteID ?? "" }
    let byURL = Dictionary(
      grouping: stories.filter { $0.url != nil && $0.remoteID?.contains("?unit=") != true }
    ) { $0.url?.secured }
    var claimed: [UUID: DeskOffer?] = [:]

    func offer(_ card: AccountCard) -> DeskOffer? {
      var copies = byKey[card.key] ?? []
      if card.unit == nil, let url = card.url { copies += byURL[url.secured] ?? [] }
      let copy = copies.first {
        $0.accountID == account.ask?.owner && $0.accountID != nil && $0.remoteID == card.key
      }
      let offer = copy?.finished == true ? nil : DeskOffer(card, copy: copy)
      for copy in copies { claimed.updateValue(offer, forKey: copy.id) }
      return offer
    }

    let cards = account.cards.map(offer)
    let picks = local.offers.compactMap { pick -> DeskOffer? in
      if let claim = claimed[pick.id] { return claim }
      return byID[pick.id].map { DeskOffer(pick, story: $0) }
    }
    let resumed =
      time == nil && local.topic.isEmpty && picks.first?.role == .resume
      && local.offers.first?.id.uuidString == lastRead
    let lead = lead ?? (resumed ? 1 : 0)
    var seen = Set<String>()
    var offers: [DeskOffer] = []
    offers += picks.prefix(lead)
    offers += cards.prefix(account.head).compactMap { $0 }
    offers += picks.dropFirst(lead)
    offers += cards.dropFirst(account.head).compactMap { $0 }
    offers = offers.filter { seen.insert($0.id).inserted }

    self.time = time
    self.topic = local.topic
    self.lastRead = lastRead
    self.offers = offers
    self.lead = lead
    let nearest = [
      local.longer.flatMap { pick in byID[pick.id].map { DeskOffer(pick, story: $0) } },
      account.shortest.flatMap(offer),
    ].compactMap { $0 }
    longer =
      offers.isEmpty ? nearest.min { ($0.minutes ?? .max) < ($1.minutes ?? .max) } : nil
  }
}

@MainActor @Observable final class AccountPicks {
  enum Action: String { case presented, skipped, saved, opened }

  private(set) var deal = AccountDeal()
  private(set) var saved: [String: Bool] = [:]
  private(set) var saving = Set<String>()
  @ObservationIgnored private var paging: AccountAsk?
  @ObservationIgnored private var presented = Set<String>()
  @ObservationIgnored private var prepared = Set<String>()
  @ObservationIgnored private var session: (ask: AccountAsk, id: Task<String?, Never>)?
  @ObservationIgnored private var tail: Task<Void, Never>?
  @ObservationIgnored private let log = Logger(
    subsystem: "xyz.planetaryescape.Marginalia", category: "desk")

  func load(
    _ ask: AccountAsk?, from source: any DeskSource, patience: Duration = .milliseconds(1200)
  ) async {
    guard let ask else {
      reset()
      return
    }
    guard deal.ask != ask || deal.phase != .ready else { return }
    if let owner = deal.ask?.owner, owner != ask.owner { reset() }
    if deal.covers(ask) {
      deal.ask = ask
      if deal.phase != .ready { deal.phase = .waiting }
    } else {
      deal = AccountDeal(ask: ask, phase: .waiting)
      presented = []
    }
    if !ask.topic.isEmpty {
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
    }
    let timer = Task {
      try? await Task.sleep(for: patience)
      guard !Task.isCancelled, deal.ask == ask, deal.phase == .waiting else { return }
      deal.phase = .slow
    }
    defer { timer.cancel() }
    do {
      let next = try await fetch(ask, from: source)
      guard current(ask, source) else { return }
      deal = next
    } catch {
      guard current(ask, source) else { return }
      log.error("Desk picks failed: \(error.localizedDescription)")
      deal.phase = .failed
    }
  }

  func more(from source: any DeskSource) async {
    guard let ask = deal.ask, let time = ask.time, deal.phase == .ready, deal.more, paging != ask
    else { return }
    paging = ask
    defer { if paging == ask { paging = nil } }
    deal.stalled = false
    var next = deal
    do {
      repeat {
        try await turn(&next, time: time, from: source)
      } while next.more
        && next.cards.count == deal.cards.count && current(ask, source)
      guard current(ask, source) else { return }
      deal = next
    } catch {
      guard current(ask, source) else { return }
      log.error("More desk picks failed: \(error.localizedDescription)")
      deal.stalled = true
    }
  }

  func record(_ action: Action, _ card: AccountCard, to source: any DeskSource) {
    guard let ask = deal.ask, ask.owner == source.owner else { return }
    if action == .presented, !presented.insert(card.key).inserted { return }
    let pending = sessionID(for: ask, from: source)
    let previous = tail
    let work = Task {
      if action != .presented { await previous?.value }
      do {
        let id = await pending?.value
        guard source.owner == ask.owner else { return }
        var args: [String: Any] = ["articleId": card.article, "action": action.rawValue]
        if let id { args["sessionId"] = id }
        let _: Acknowledgement = try await source.mutate("sessions:recordInteraction", args)
        if action == .opened, let id, source.owner == ask.owner {
          let _: Acknowledgement = try await source.mutate(
            "sessions:updateStatus",
            ["sessionId": id, "readingStatus": "reading", "articleId": card.article])
        }
      } catch {
        log.error("Desk interaction failed: \(error.localizedDescription)")
      }
    }
    if action != .presented { tail = work }
  }

  func checkSaved(_ card: AccountCard, from source: any DeskSource) async {
    guard let owner = source.owner, saved[card.article] == nil else { return }
    do {
      let value: Bool = try await source.query(
        "savedArticles:isSaved", ["articleId": card.article])
      guard source.owner == owner, deal.ask?.owner == owner, saved[card.article] == nil else {
        return
      }
      saved[card.article] = value
    } catch {
      log.error("Saved state failed: \(error.localizedDescription)")
    }
  }

  func save(_ value: Bool, _ card: AccountCard, to source: any DeskSource) async throws {
    guard let owner = source.owner, saving.insert(card.article).inserted else { return }
    let before = saved[card.article]
    saved[card.article] = value
    defer { saving.remove(card.article) }
    do {
      let _: Acknowledgement = try await source.mutate(
        value ? "savedArticles:save" : "savedArticles:unsave", ["articleId": card.article])
    } catch {
      if source.owner == owner { saved[card.article] = before }
      throw error
    }
    if value { record(.saved, card, to: source) }
  }

  func open(_ offer: DeskOffer, copy: Story?, from source: any DeskSource) async throws -> Story {
    if let copy, !offer.ahead { return copy }
    guard let card = offer.card, let owner = source.owner else { throw ReaderError.login }
    do {
      return try await source.readArticle(card.article, unit: card.unit)
    } catch {
      guard let copy, source.owner == owner else { throw error }
      return copy
    }
  }

  func prepare(_ cards: [AccountCard], with source: any DeskSource) async {
    let ids = cards.filter(\.deferred).map(\.article).filter { !prepared.contains($0) }
    guard !ids.isEmpty else { return }
    prepared.formUnion(ids)
    do {
      let _: Acknowledgement = try await source.mutate(
        "articles:annotateAhead", ["articleIds": ids])
    } catch {
      prepared.subtract(ids)
      log.error("Annotating ahead failed: \(error.localizedDescription)")
    }
  }

  private func reset() {
    deal = AccountDeal()
    saved = [:]
    presented = []
    prepared = []
    session = nil
    paging = nil
  }

  private func current(_ ask: AccountAsk, _ source: any DeskSource) -> Bool {
    !Task.isCancelled && deal.ask == ask && source.owner == ask.owner
  }

  private func sessionID(for ask: AccountAsk, from source: any DeskSource)
    -> Task<String?, Never>?
  {
    guard let time = ask.time, ask.topic.isEmpty else { return nil }
    if let session, session.ask == ask { return session.id }
    let task = Task { () -> String? in
      do {
        let id: String = try await source.mutate(
          "sessions:create",
          ["requestedMinutes": time.rawValue, "clientKey": UUID().uuidString.lowercased()])
        return id
      } catch {
        log.error("Reading session failed: \(error.localizedDescription)")
        return nil
      }
    }
    session = (ask, task)
    return task
  }

  private func fetch(_ ask: AccountAsk, from source: any DeskSource) async throws -> AccountDeal {
    var next = AccountDeal(ask: ask, phase: .ready)
    if !ask.topic.isEmpty {
      guard ask.topic.count > 1 else { return next }
      async let named: [Match] = source.query("titleSearch:matchTitles", ["query": ask.topic])
      async let mentioned: [Match] = source.query("titleSearch:matchText", ["query": ask.topic])
      let titled = try await named.filter { $0.names(ask.topic) }
        .map { $0.card(reason: "Your topic is in the title.") }
      let texts = try await mentioned.map { $0.card(reason: "Your topic comes up in the text.") }
      var seen = Set<String>()
      let found = (titled + texts).compactMap { $0 }.filter { seen.insert($0.key).inserted }
      next.cards = found.filter { card in
        guard let time = ask.time else { return true }
        return card.minutes.map(time.fits) ?? false
      }
      if next.cards.isEmpty {
        next.shortest =
          found.filter { $0.minutes != nil }
          .min { ($0.minutes ?? .max) < ($1.minutes ?? .max) }?.longer
      }
    } else if let time = ask.time {
      let head: [Suggestion] = try await source.query(
        "suggestions:forWindow", ["requestedMinutes": time.rawValue])
      next.append(head, time: time)
      next.more = true
      while next.cards.isEmpty, next.more { try await turn(&next, time: time, from: source) }
      if next.cards.isEmpty {
        let shortest: Shortest? = try await source.query("suggestions:shortestUnread", [:])
        next.shortest = shortest?.card
      }
    } else {
      let resume: Resume = try await source.query("sessions:getContinue", [:])
      next.cards = [resume.item?.card].compactMap { $0 }
      if resume.ready == true && resume.item == nil {
        let due: [Revisit]? = try? await source.query("lovedArticles:getDueForReview", [:])
        next.revisit = due?.first
      }
    }
    next.head = next.cards.count
    return next
  }

  private func turn(_ deal: inout AccountDeal, time: DeskTime, from source: any DeskSource)
    async throws
  {
    let options: [String: Any] = [
      "numItems": 10, "cursor": deal.cursor.map { $0 as Any } ?? NSNull(),
    ]
    let page: Page = try await source.query(
      "suggestions:moreForWindow",
      ["requestedMinutes": time.rawValue, "paginationOpts": options])
    deal.append(page.page, time: time)
    deal.cursor = page.continueCursor
    deal.more = !page.isDone
  }
}

extension AccountDeal {
  fileprivate mutating func append(_ suggestions: [Suggestion], time: DeskTime) {
    var seen = Set(cards.map(\.key))
    cards += suggestions.map { $0.card(time) }.filter { card in
      card.minutes.map(time.fits) ?? false && seen.insert(card.key).inserted
    }
  }
}

extension AccountCard {
  fileprivate var longer: AccountCard {
    AccountCard(
      article: article, unit: unit, title: title, url: url, source: source, minutes: minutes,
      progress: progress, role: .longer, reason: "The shortest is \(minutes ?? 0) min.",
      deferred: deferred)
  }

  fileprivate static func source(author: String?, url: URL?) -> String {
    if let author, !author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return author }
    return url?.host()?.replacingOccurrences(of: "www.", with: "") ?? "Your account"
  }

  fileprivate static func link(_ text: String?) -> URL? {
    text.flatMap { URL(string: $0) }.flatMap { $0.isArticle ? $0 : nil }
  }
}

private struct Suggestion: Decodable {
  struct Book: Decodable { let unitIndex: Double }
  let _id: String
  let title: String
  let author: String?
  let url: String?
  let estimatedReadMinutes: Double
  let deferred: Bool?
  let reason: String?
  let book: Book?

  func card(_ time: DeskTime) -> AccountCard {
    let minutes = Int(estimatedReadMinutes.rounded(.up))
    let link = AccountCard.link(url)
    return AccountCard(
      article: _id, unit: book.map { Int($0.unitIndex) }, title: title, url: link,
      source: AccountCard.source(author: author, url: link), minutes: minutes, progress: nil,
      role: .fit,
      reason: time == .open && minutes > time.rawValue
        ? "A long read, for when you have room." : reason ?? "",
      deferred: deferred ?? false)
  }
}

private struct Page: Decodable {
  let page: [Suggestion]
  let isDone: Bool
  let continueCursor: String
}

private struct Shortest: Decodable {
  let _id: String
  let title: String
  let estimatedReadMinutes: Double

  var card: AccountCard {
    AccountCard(
      article: _id, unit: nil, title: title, url: nil, source: "Your account",
      minutes: Int(estimatedReadMinutes.rounded(.up)), progress: nil, role: .longer, reason: "",
      deferred: false
    ).longer
  }
}

private struct Resume: Decodable {
  struct Article: Decodable {
    let _id: String
    let title: String
  }
  struct Part: Decodable {
    let number: Double
    let count: Double
    let title: String
    let format: String?
  }
  struct Item: Decodable {
    let article: Article
    let scrollPercent: Double
    let remainingMinutes: Double?
    let unitIndex: Double?
    let part: Part?

    var card: AccountCard {
      let place = part.map {
        $0.format == "epub"
          ? "Pick up at “\($0.title)”." : "Pick up at part \(Int($0.number)) of \(Int($0.count))."
      }
      return AccountCard(
        article: article._id, unit: unitIndex.map { Int($0) }, title: article.title, url: nil,
        source: "Your account", minutes: remainingMinutes.map { Int($0.rounded(.up)) },
        progress: min(1, max(0, scrollPercent / 100)), role: .resume,
        reason: place ?? "Pick up where you stopped.", deferred: false)
    }
  }
  let ready: Bool?
  let item: Item?
}

private struct Match: Decodable {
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
