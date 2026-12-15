import Foundation
import Network
import Observation

struct OfflineStamp: Codable, Equatable {
  var version: String?
  var synced: Date?
  var automatic = false
}

struct OfflineEntry: Decodable {
  let _id: String
  let isBook: Bool
  let bookUnitCount: Int?
  let resume: AccountPlace?
  let bookProgress: AccountPlace?
  let contentVersion: String

  var place: AccountPlace? { isBook ? bookProgress : resume }
  var rank: Int {
    let started = isBook ? (bookProgress?.unit ?? -1) >= 0 : (resume?.percent ?? 0) > 0
    return started ? 0 : isBook ? 2 : 1
  }
}

struct OfflinePage: Decodable {
  let page: [OfflineEntry]
  let isDone: Bool
  let continueCursor: String
}

struct OfflineBook: Decodable {
  struct Article: Decodable { let bookUnitCount: Int? }
  struct Unit: Decodable {
    let unitIndex: Int
    let revision: Int
  }
  let article: Article
  let unitRevisions: [Unit]
}

extension Library {
  func canRelease(_ story: Story) -> Bool {
    guard let sync = story.sync, story.accountID != nil, story.accountID == activeAccount,
      story.parted != true, !sync.pending(story), !story.holdsUnsentWords,
      !reading.contains(story.id)
    else { return false }
    return !twins.contains { $0.shelf == story.shelf }
  }

  func release(_ leaving: [Story]) async throws {
    guard !leaving.isEmpty else { return }
    let ids = Set(leaving.map(\.id))
    stories.removeAll { ids.contains($0.id) }
    await PictureShelf.shared.forget(leaving)
    try await persistAside()
  }

  func arrange(_ ranks: [String: Int]) {
    let places = stories.indices.compactMap { index -> (index: Int, rank: Int)? in
      guard stories[index].stamp?.automatic == true, stories[index].accountID == activeAccount,
        let rank = stories[index].remoteID.flatMap({ ranks[$0] })
      else { return nil }
      return (index, rank)
    }
    let sorted = places.sorted { $0.rank < $1.rank }
    guard sorted.map(\.index) != places.map(\.index) else { return }
    var next = stories
    for (place, story) in zip(places, sorted) { next[place.index] = stories[story.index] }
    stories = next
  }
}

extension Story {
  func replacing(_ prior: Story) -> Story {
    var next = self
    func moved(_ index: Int) -> Int {
      guard index > 0, prior.paragraphs.indices.contains(index) else { return 0 }
      return place(of: prior.paragraphs[index]) ?? min(index, paragraphs.count - 1)
    }
    next.id = prior.id
    next.stamp = prior.stamp
    next.position = moved(prior.position)
    next.audioPosition = moved(prior.audioPosition)
    next.sync?.position = next.position
    if sync?.unit != nil {
      next.finished = prior.finished
      next.sync?.finished = prior.finished
    }
    next.summary = prior.summary
    next.topics = prior.topics
    next.prompts = prior.prompts
    return next
  }

  mutating func follow(_ place: AccountPlace) {
    guard var sync, !sync.pending(self), sync.ignoreOldPlace != true else { return }
    if let unit = sync.unit, unit <= (place.finishedThrough ?? -1) {
      finished = true
      sync.finished = true
    }
    if !finished {
      position = max(position, place.location(unit: sync.unit, count: paragraphs.count))
      sync.position = position
    }
    self.sync = sync
  }
}

@MainActor @Observable final class OfflineLibrary {
  struct Record: Codable, Equatable {
    var synced: Date?
    var unfinished = false
    var kept = 0
    var total = 0
    var books = 0
    var failed = 0
    var held = [String: OfflineStamp]()
    var unreadable = [String: String]()
    var declined = Set<String>()
    var pictures = [String]()
  }

  private final class Pass {
    var queue: [OfflineEntry] = []
    var halt: Error?
    var streak = 0
  }

  private static let every: TimeInterval = 15 * 60
  private static let stale: TimeInterval = 7 * 24 * 60 * 60
  private static let atOnce = 3
  private static let page = 25
  static let switchKey = "offlineDownloads"

  private(set) var on: Bool
  private(set) var record = Record()
  private(set) var syncing = false { didSet { account?.library?.busy = syncing } }
  private(set) var savingPictures = false
  private(set) var constrained = false
  private(set) var online = true
  private(set) var problem: String?
  var active = false
  @ObservationIgnored weak var account: AccountReader?
  @ObservationIgnored var now: () -> Date = { Date() }
  @ObservationIgnored var keepPictures: (Story) async -> Void = {
    await PictureShelf.shared.keep($0)
  }
  @ObservationIgnored private let preferences: UserDefaults
  @ObservationIgnored private var owner: String?
  @ObservationIgnored private var pass: Pass?
  @ObservationIgnored private var run: Task<Void, Never>?
  @ObservationIgnored private var retry: Task<Void, Never>?
  @ObservationIgnored private var next: Date?
  @ObservationIgnored private var strikes = 0
  @ObservationIgnored private var monitor: NWPathMonitor?

  init(preferences: UserDefaults) {
    self.preferences = preferences
    on = preferences.object(forKey: Self.switchKey) as? Bool ?? true
  }

  static func wait(after strikes: Int) -> TimeInterval {
    min(every, 30 * pow(2, Double(max(0, strikes - 1))))
  }

  func load(_ owner: String?) {
    guard self.owner != owner else { return }
    self.owner = owner
    record =
      owner.flatMap { preferences.data(forKey: Self.key($0)) }
      .flatMap { try? JSONDecoder().decode(Record.self, from: $0) } ?? Record()
    problem = nil
    next = nil
    strikes = 0
  }

  func forget(_ reader: String? = nil) {
    if let reader, reader != owner {
      preferences.removeObject(forKey: Self.key(reader))
      return
    }
    stop()
    if let owner { preferences.removeObject(forKey: Self.key(owner)) }
    record = Record()
  }

  func wait() async { await run?.value }

  func stop() {
    let running = pass != nil
    pass = nil
    run?.cancel()
    run = nil
    retry?.cancel()
    retry = nil
    guard running else { return }
    syncing = false
    savingPictures = false
    save()
  }

  func sync(manual: Bool = false) {
    guard let account, let library = account.library, let owner = account.owner,
      self.owner == owner, library.activeAccount == owner, library.loadFailure == nil, !syncing
    else { return }
    guard on else {
      Task { await release(from: library) { $0.stamp?.automatic == true } }
      return
    }
    guard !constrained, online else { return }
    if !manual, let next, now() < next {
      retry(in: next.timeIntervalSince(now()))
      return
    }
    let due =
      manual || record.unfinished || record.failed > 0
      || record.synced.map { now().timeIntervalSince($0) >= Self.every } ?? true
    guard due || !record.pictures.isEmpty && !savingPictures else { return }
    stop()
    let pass = Pass()
    self.pass = pass
    if due {
      next = nil
      problem = nil
      record.unfinished = true
      syncing = true
    }
    run = Task {
      if due { await download(pass, owner, account, library) }
      await savePictures(pass, library)
    }
  }

  func turn(_ on: Bool) async {
    self.on = on
    guard on else {
      preferences.set(false, forKey: Self.switchKey)
      stop()
      record = Record()
      problem = nil
      save()
      if let library = account?.library {
        await release(from: library) { $0.stamp?.automatic == true }
      }
      return
    }
    preferences.removeObject(forKey: Self.switchKey)
    record.declined = []
    sync(manual: true)
  }

  func clear() async {
    guard let library = account?.library, library.activeAccount != nil else { return }
    stop()
    for book in BookDownloads.shared.jobs.keys { BookDownloads.shared.cancel(book) }
    record = Record()
    problem = nil
    save()
    await release(from: library) { _ in true }
  }

  func remove(book: String) async {
    guard let library = account?.library else { return }
    BookDownloads.shared.cancel(book)
    decline(book)
    await release(from: library) { $0.sync?.article == book && $0.sync?.unit != nil }
  }

  func decline(_ remoteID: String?) {
    guard let remoteID, owner != nil else { return }
    record.declined.insert(remoteID)
    save()
  }

  func network(constrained: Bool, online: Bool) {
    guard (constrained, online) != (self.constrained, self.online) else { return }
    self.constrained = constrained
    self.online = online
    guard !constrained, online else {
      stop()
      return
    }
    next = nil
    strikes = 0
    if active { sync() }
  }

  func watch() {
    guard monitor == nil else { return }
    let monitor = NWPathMonitor()
    monitor.pathUpdateHandler = { [weak self] path in
      let constrained = path.isConstrained
      let online = path.status == .satisfied
      Task { @MainActor in self?.network(constrained: constrained, online: online) }
    }
    monitor.start(queue: .main)
    self.monitor = monitor
  }

  private func release(from library: Library, _ chosen: (Story) -> Bool) async {
    do {
      try await library.release(library.stories.filter { chosen($0) && library.canRelease($0) })
    } catch { problem = "Couldn’t remove the copies from this device. Try again." }
  }

  private func download(
    _ pass: Pass, _ owner: String, _ account: AccountReader, _ library: Library
  ) async {
    do {
      await account.flush()
      let entries = try await manifest(from: account)
      let wanted = try await settle(entries, owner, library)
      pass.queue = wanted.enumerated().sorted {
        ($0.element.rank, $0.offset) < ($1.element.rank, $1.offset)
      }.map(\.element)
      await withTaskGroup(of: Void.self) { group in
        for _ in 0..<Self.atOnce {
          group.addTask { @MainActor in await self.work(pass, owner, account, library) }
        }
      }
      try Task.checkCancellation()
      if let halt = pass.halt { throw halt }
      library.arrange(Self.ranks(entries))
      try await library.persistAside()
      guard self.pass === pass else { return }
      record.synced = now()
      record.unfinished = false
      if record.failed > 0 {
        problem =
          "\(record.failed) \(record.failed == 1 ? "item" : "items") didn’t download. Marginalia tries again soon."
        later()
      } else {
        strikes = 0
      }
    } catch {
      guard self.pass === pass else { return }
      problem =
        error is StoreError
        ? error.plain : "Your library didn’t finish downloading. Marginalia tries again soon."
      later()
    }
    syncing = false
    save()
  }

  private func manifest(from account: AccountReader) async throws -> [OfflineEntry] {
    var entries = [OfflineEntry]()
    var seen = Set<String>()
    var cursor: String?
    repeat {
      let next: OfflinePage = try await account.query(
        "offlineSync:manifest", AccountShelf.options(Self.page, after: cursor))
      entries += next.page.filter { seen.insert($0._id).inserted }
      let following = next.isDone || next.continueCursor.isEmpty ? nil : next.continueCursor
      guard following == nil || following != cursor else { throw ReaderError.service }
      cursor = following
    } while cursor != nil
    try Task.checkCancellation()
    return entries
  }

  private func settle(_ entries: [OfflineEntry], _ owner: String, _ library: Library)
    async throws -> [OfflineEntry]
  {
    let places = Dictionary(
      entries.map { ($0._id, $0) }, uniquingKeysWith: { first, _ in first })
    let leaving = library.stories.filter {
      $0.stamp?.automatic == true && $0.accountID == owner
        && places[$0.sync?.article ?? ""] == nil && library.canRelease($0)
    }
    if !leaving.isEmpty {
      try await library.release(leaving)
      try Task.checkCancellation()
    }
    let current = { (key: String) in places[OfflineCopies.part(key).article] != nil }
    record.held = record.held.filter { current($0.key) }
    record.unreadable = record.unreadable.filter { current($0.key) }
    let stamps = stamps(owner, library)
    record.declined = record.declined.filter { current($0) && stamps[$0] == nil }
    for index in library.stories.indices where library.stories[index].accountID == owner {
      let story = library.stories[index]
      guard !library.reading.contains(story.id),
        let place = places[story.sync?.article ?? ""]?.place
      else { continue }
      var moved = story
      moved.follow(place)
      if moved != story { library.stories[index] = moved }
    }
    let wanted = entries.filter { !record.declined.contains($0._id) }
    let missing = wanted.filter { !complete($0, stamps) }
    let waiting = Set(missing.map(\._id))
    record.total = wanted.count
    record.kept = wanted.count - missing.count
    record.books = wanted.filter { $0.isBook && !waiting.contains($0._id) }.count
    record.failed = 0
    return missing
  }

  private func stamps(_ owner: String, _ library: Library) -> [String: OfflineStamp] {
    Dictionary(
      library.stories.compactMap { story in
        guard story.accountID == owner, let key = story.remoteID else { return nil }
        return (key, story.stamp ?? OfflineStamp())
      }, uniquingKeysWith: { first, _ in first })
  }

  private func fresh(_ stamp: OfflineStamp?, _ version: String) -> Bool {
    guard let stamp, stamp.version == version, let synced = stamp.synced else { return false }
    return now().timeIntervalSince(synced) < Self.stale
  }

  private func settled(_ key: String, _ version: String, _ stamps: [String: OfflineStamp]) -> Bool {
    record.declined.contains(key) || record.unreadable[key] == version
      || fresh(stamps[key], version)
  }

  private func complete(_ entry: OfflineEntry, _ stamps: [String: OfflineStamp]) -> Bool {
    guard entry.isBook else { return settled(entry._id, entry.contentVersion, stamps) }
    return fresh(record.held[entry._id], entry.contentVersion)
      && (0..<(entry.bookUnitCount ?? 0)).allSatisfy { unit in
        let key = Self.key(entry._id, unit)
        return stamps[key] != nil || record.unreadable[key] != nil
          || record.declined.contains(key)
      }
  }

  private func work(
    _ pass: Pass, _ owner: String, _ account: AccountReader, _ library: Library
  ) async {
    while self.pass === pass, pass.halt == nil, !Task.isCancelled, !pass.queue.isEmpty {
      let entry = pass.queue.removeFirst()
      do {
        if entry.isBook {
          try await keepBook(entry, pass, owner, account, library)
        } else {
          try await keep(
            entry, unit: nil, version: entry.contentVersion, owner, account, library)
        }
        guard self.pass === pass else { return }
        pass.streak = 0
        record.kept += 1
        if entry.isBook { record.books += 1 }
      } catch ReaderError.gone {
        guard self.pass === pass else { return }
        record.total -= 1
      } catch {
        guard self.pass === pass, !Task.isCancelled else { return }
        pass.streak += 1
        if error is StoreError || pass.streak >= Self.atOnce
          || [.login, .unreachable].contains(error as? ReaderError)
        {
          pass.halt = pass.halt ?? error
        } else if !(error is CancellationError) {
          record.failed += 1
        }
      }
    }
  }

  private func keepBook(
    _ entry: OfflineEntry, _ pass: Pass, _ owner: String, _ account: AccountReader,
    _ library: Library
  ) async throws {
    let answer: OfflineBook? = try await account.query(
      "offlineSync:articleBundle", ["articleId": entry._id, "paged": true])
    guard let book = answer else { throw ReaderError.gone }
    let revisions = Dictionary(
      book.unitRevisions.map { ($0.unitIndex, $0.revision) }, uniquingKeysWith: max)
    let stamps = stamps(owner, library)
    for unit in 0..<(book.article.bookUnitCount ?? 0) {
      let version = String(revisions[unit] ?? 0)
      guard !settled(Self.key(entry._id, unit), version, stamps) else { continue }
      guard pass.halt == nil else { throw CancellationError() }
      try await keep(entry, unit: unit, version: version, owner, account, library)
    }
    guard self.pass === pass else { return }
    record.held[entry._id] = OfflineStamp(version: entry.contentVersion, synced: now())
  }

  private func keep(
    _ entry: OfflineEntry, unit: Int?, version: String, _ owner: String,
    _ account: AccountReader, _ library: Library
  ) async throws {
    let key = Self.key(entry._id, unit)
    do {
      let copy = try await account.bring(entry._id, unit: unit, automatic: true)
      try await account.reconcile(copy.id, refresh: true, bootstrap: copy.response)
      if unit == nil { await account.enrich(copy.id) }
    } catch is ShelfAction.Busy {
      return
    } catch ReaderError.empty {
      try Task.checkCancellation()
      record.unreadable[key] = version
      return
    } catch ReaderError.changed {}
    try Task.checkCancellation()
    guard
      let index = library.stories.firstIndex(where: {
        $0.remoteID == key && $0.accountID == owner
      })
    else { return }
    var story = library.stories[index]
    story.stamp = OfflineStamp(
      version: version, synced: now(), automatic: story.stamp?.automatic == true)
    if let place = entry.place, !library.reading.contains(story.id) { story.follow(place) }
    library.stories[index] = story
    let pictured = story.looks?.values.contains { !($0.before + $0.after).isEmpty } == true
    if pictured, !record.pictures.contains(key) { record.pictures.append(key) }
  }

  private func savePictures(_ pass: Pass, _ library: Library) async {
    guard self.pass === pass else { return }
    savingPictures = !record.pictures.isEmpty
    while let key = record.pictures.first {
      let story = library.stories.first { $0.remoteID == key && $0.accountID == owner }
      if let story { await keepPictures(story) }
      guard self.pass === pass, !Task.isCancelled else { return }
      record.pictures.removeAll { $0 == key }
    }
    savingPictures = false
    self.pass = nil
    save()
  }

  private func later() {
    strikes += 1
    let wait = Self.wait(after: strikes)
    next = now().addingTimeInterval(wait)
    retry(in: wait)
  }

  private func retry(in wait: TimeInterval) {
    retry?.cancel()
    retry = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(wait)) } catch { return }
      self?.next = nil
      self?.sync()
    }
  }

  private func save() {
    guard let owner, let data = try? JSONEncoder().encode(record) else { return }
    preferences.set(data, forKey: Self.key(owner))
  }

  private static func key(_ owner: String) -> String { "offlineLibrary-" + owner }

  private static func key(_ article: String, _ unit: Int?) -> String {
    article + (unit.map { "?unit=\($0)" } ?? "")
  }

  private static func ranks(_ entries: [OfflineEntry]) -> [String: Int] {
    var keys = entries.filter { !$0.isBook }.map(\._id)
    for book in entries where book.isBook {
      keys += (0..<(book.bookUnitCount ?? 0)).map { key(book._id, $0) }
    }
    return Dictionary(zip(keys, 0...), uniquingKeysWith: min)
  }
}
