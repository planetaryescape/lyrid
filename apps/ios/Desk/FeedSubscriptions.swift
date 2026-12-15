import Foundation
import Observation

struct FeedSubscription: Decodable, Identifiable {
  let _id: String
  var id: String { _id }
  let title, url: String
  let isActive: Bool
  let lastFetchedAt, checkingSince: Double?
  let articleCount, checkRun: Int?
  let lastError: String?
}

extension FeedSubscription {
  var trouble: String? {
    guard let lastError else { return nil }
    if ["404", "410"].contains(where: lastError.contains) {
      return "This feed is no longer at this address. Find its new address, or unsubscribe."
    }
    if ["401", "403", "429"].contains(where: lastError.contains) {
      return "The site refused the last check. Marginalia tries again later."
    }
    return "The last check didn’t finish. Marginalia tries again later."
  }

  init(_ feed: StoryFeed) {
    self.init(
      _id: feed._id, title: feed.title, url: "", isActive: feed.isActive, lastFetchedAt: nil,
      checkingSince: nil, articleCount: nil, checkRun: nil, lastError: nil)
  }
}

struct FeedCheck: Decodable {
  let active: Bool
  let deadline: Double
  let processed, run: Int
  let total: Int?

  static func checking(_ status: Self?, feeds: [FeedSubscription], requested: Int?, now: Date)
    -> Bool
  {
    if let requested, requested > (status?.run ?? 0) { return true }
    let ms = now.timeIntervalSince1970 * 1000
    if let status { return status.active && status.deadline > ms }
    guard let latest = feeds.compactMap(\.checkingSince).max() else { return false }
    return latest + 600_000 > ms
  }
}

struct FeedSuggestion: Decodable {
  let feedId: String
  let offered, opened: Int
}

struct FeedReadwise: Decodable {
  struct Progress: Decodable {
    let active, backfilling: Bool
    let phase: String
    let scanned, imported, skipped: Int
  }
  let connected: Bool
  var unavailable: Bool?
  let source, last4, error: String?
  let checkedAt, syncedAt: Double?
  let pendingAnnotations: Int?
  let progress: Progress?

  var refused: Bool {
    guard let error = error?.lowercased() else { return false }
    return ["401", "403", "token", "unauthor"].contains(where: error.contains)
  }
  var trouble: String? {
    guard error != nil else { return nil }
    return refused
      ? "Readwise no longer accepts your token. Connect again with a new one."
      : "The last sync stopped before the end. Your articles are safe."
  }
}

@MainActor @Observable final class FeedSubscriptions {
  let account: AccountReader
  let owner: String
  private(set) var feeds: [FeedSubscription]?
  private(set) var suggestions: [FeedSuggestion] = []
  private(set) var status: FeedCheck?
  private(set) var readwise: FeedReadwise?
  private(set) var refreshing = false
  private(set) var busy = false
  private(set) var refreshFailure: String?
  private(set) var checking = false
  private(set) var starting = false
  private var requested: Int?
  private var generation = 0
  private var syncRequested: Date?
  var message: String?
  var failure: String?
  var progress: FeedImport?

  init(account: AccountReader, owner: String) {
    self.account = account
    self.owner = owner
  }

  var waitingForRun: Bool {
    starting || (requested ?? 0) > (status?.run ?? 0)
  }

  var watching: Bool {
    checking
      || (readwise?.connected == true && readwise?.progress?.active == true
        && readwise?.error == nil)
      || (syncRequested?.timeIntervalSinceNow ?? -90) > -90
  }

  func refresh() async {
    guard account.owner == owner else { return }
    generation += 1
    let ticket = generation
    refreshing = true
    defer { if ticket == generation { refreshing = false } }
    do {
      let items: [FeedSubscription] = try await account.query("feeds:list")
      guard ticket == generation else { return }
      feeds = items
      let run: FeedCheck? = try await account.query("feedPolling:status")
      guard ticket == generation else { return }
      status = run
      defer {
        if ticket == generation {
          checking = FeedCheck.checking(run, feeds: items, requested: requested, now: Date())
          if !checking { requested = nil }
        }
      }
      let hints: [FeedSuggestion] = try await account.query("feedSuggestions:list")
      guard ticket == generation else { return }
      suggestions = hints
      let connection: FeedReadwise = try await account.query("readwise:status")
      guard ticket == generation else { return }
      readwise = connection
      refreshFailure = nil
    } catch {
      if ticket == generation && !Task.isCancelled {
        refreshFailure = error.blocking("Some of your sources didn’t refresh.")
      }
    }
  }

  func perform(_ errorMessage: String, _ work: () async throws -> String?) async {
    guard account.owner == owner, !busy else { return }
    busy = true
    message = nil
    failure = nil
    defer { busy = false }
    do { message = try await work() } catch let error as FeedFileError {
      failure = error.rawValue
    } catch let refusal as Refusal { failure = refusal.reason } catch { failure = errorMessage }
    if account.owner == owner { await refresh() }
  }

  func check() async {
    guard !checking, !starting else { return }
    starting = true
    defer { starting = false }
    await perform("Couldn’t start the feed check. Try again.") {
      requested = try await account.invoke("action", "feeds:pollNow", [:])
      guard requested != nil else { throw ReaderError.service }
      checking = true
      return nil
    }
  }

  func sync() async {
    await perform("Couldn’t start the Readwise sync. Try again.") {
      let _: Acknowledgement = try await account.invoke("action", "readwise:syncNow", [:])
      syncRequested = Date()
      return "Readwise sync requested."
    }
  }

  func connectReadwise(_ token: String) async {
    await perform("Couldn’t connect Readwise. Check your connection and try again.") {
      let _: Acknowledgement = try await account.invoke(
        "action", "readwise:connect", ["token": token])
      syncRequested = Date()
      return "Readwise connected. Your first sync is starting."
    }
  }

  func disconnectReadwise() async {
    await perform("Couldn’t disconnect Readwise. Try again.") {
      try await account.send("readwise:disconnect", [:])
      return "Readwise disconnected."
    }
  }

  func importFile(_ file: URL? = nil) async {
    await perform("Import stopped. Resume to continue from the last confirmed batch.") {
      if let file {
        progress = nil
        let entries: [FeedEntry]
        do { entries = try await Task.detached { try FeedFile.read(file) }.value } catch let error
          as FeedFileError
        { throw error } catch { throw FeedFileError.invalid }
        progress = FeedImport(entries: entries, owner: owner)
      }
      try await progress?.resume(using: account)
      return nil
    }
  }
}
