import XCTest

@testable import Marginalia

@MainActor final class OfflineLibraryTests: XCTestCase {
  private struct Piece {
    var lines: [String]
    var version = "1"
    var units: [Int: Int]?
    var place: [String: Any]?
    var licensed = false
    var notes: [[String: Any]] = []
  }

  private var pieces = [(id: String, piece: Piece)]()
  private var calls = [String]()
  private var requestedArticles = [String]()
  private var opened = [String]()
  private var failing: ((String, String?) -> Error?)?
  private var arrive: ((String, String?) async -> Void)?
  private var busy = 0
  private var most = 0
  private var clock = Date(timeIntervalSince1970: 1_780_000_000)
  private var folder: URL!
  private var account: AccountReader!
  private var library: Library!
  private var offline: OfflineLibrary { account.offline }

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    account = makeAccount()
  }

  override func tearDown() async throws {
    offline.stop()
    account.scheduled?.cancel()
    account.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    account = nil
    library = nil
    try? FileManager.default.removeItem(at: folder)
  }

  private func makeAccount() -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: folder.lastPathComponent)!)
    account.library = library
    account.offline.now = { [weak self] in self?.clock ?? Date() }
    account.offline.keepPictures = { _ in }
    account.connected("reader")
    account.scheduled?.cancel()
    account.transport = { [weak self] _, path, args in
      guard let self else { throw ReaderError.service }
      return try await answer(path, args)
    }
    return account
  }

  private func answer(_ path: String, _ args: [String: Any]) async throws -> Data {
    let id = args["articleId"] as? String
    calls.append(path)
    if path == "readerBootstrap:get", let id { requestedArticles.append(id) }
    busy += 1
    most = max(most, busy)
    defer { busy -= 1 }
    await Task.yield()
    await arrive?(path, id)
    if let error = failing?(path, id) { throw error }
    let piece = pieces.first { $0.id == id }?.piece
    let value: Any =
      switch path {
      case "offlineSync:manifest": page(args)
      case "offlineSync:articleBundle":
        [
          "article": ["bookUnitCount": piece?.units?.count ?? 0],
          "unitRevisions": (piece?.units ?? [:]).map {
            ["unitIndex": $0.key, "revision": $0.value]
          },
        ]
      case "readerBootstrap:get": bootstrap(id, piece, args["unitIndex"] as? Int)
      case "userNotes:listByArticle": piece?.notes ?? []
      case "highlights:listByArticle", "companionThreads:listByArticle",
        "annotations:listByArticle", "tags:forArticle":
        [Any]()
      case "lovedArticles:isLoved", "savedArticles:isSaved": false
      case "userNotes:create": "n-new"
      default: NSNull()
      }
    return try JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed)
  }

  private func page(_ args: [String: Any]) -> [String: Any] {
    let cursor = (args["paginationOpts"] as? [String: Any])?["cursor"] as? String
    let start = cursor.flatMap(Int.init) ?? 0
    let end = min(pieces.count, start + 2)
    let rows = pieces[start..<end].map { id, piece -> [String: Any] in
      var row: [String: Any] = [
        "_id": id, "isBook": piece.units != nil, "contentVersion": piece.version,
      ]
      row["bookUnitCount"] = piece.units?.count
      row[piece.units == nil ? "resume" : "bookProgress"] = piece.place
      return row
    }
    return ["page": rows, "isDone": end == pieces.count, "continueCursor": String(end)]
  }

  private func bootstrap(_ id: String?, _ piece: Piece?, _ unit: Int?) -> Any {
    guard let id, let piece else { return NSNull() }
    opened.append(id + (unit.map { "#\($0)" } ?? ""))
    var article: [String: Any] = [
      "_id": id, "title": "Title \(id)", "content": piece.lines.joined(separator: "\n"),
      "annotationStatus": "annotated",
    ]
    if piece.licensed { article["bible"] = ["reference": "John 1", "displayVersionId": 111] }
    var reply: [String: Any] = ["article": article, "isBook": piece.units != nil]
    if let unit {
      reply["unitIndex"] = unit
      reply["unitKey"] = "\(id)-key-\(unit)"
      reply["unitTitle"] = "Part \(unit)"
    }
    return reply
  }

  private func add(_ id: String, _ piece: Piece = Piece(lines: ["One", "Two", "Three"])) {
    pieces.append((id, piece))
  }

  private func change(_ id: String, _ update: (inout Piece) -> Void) throws {
    let index = try XCTUnwrap(pieces.firstIndex { $0.id == id })
    update(&pieces[index].piece)
  }

  private func sync(manual: Bool = true) async {
    offline.sync(manual: manual)
    await offline.wait()
    account.scheduled?.cancel()
  }

  private var kept: [String] { library.stories.compactMap(\.remoteID) }

  private func copy(_ key: String) throws -> Story {
    try XCTUnwrap(library.stories.first { $0.remoteID == key })
  }

  private func edit(_ key: String, _ update: (inout Story) -> Void) throws {
    let index = try XCTUnwrap(library.stories.firstIndex { $0.remoteID == key })
    update(&library.stories[index])
  }

  func testEveryUnreadArticleAndUnfinishedBookIsKeptInOrder() async throws {
    add("b", Piece(lines: ["One", "Two"], units: [0: 0, 1: 3, 2: 0]))
    for id in ["a1", "a2", "a3", "a4"] { add(id) }
    try change("a3") { $0.place = ["percent": 50.0, "paragraphIndex": 1] }
    await sync()
    XCTAssertEqual(kept, ["a1", "a2", "a3", "a4", "b?unit=0", "b?unit=1", "b?unit=2"])
    XCTAssertTrue(library.stories.allSatisfy { $0.stamp?.automatic == true })
    XCTAssertEqual(requestedArticles.first, "a3")
    XCTAssertEqual(try copy("a3").position, 1)
    XCTAssertEqual(offline.record.kept, 5)
    XCTAssertEqual(offline.record.total, 5)
    XCTAssertEqual(offline.record.books, 1)
    XCTAssertEqual(offline.record.synced, clock)
    XCTAssertEqual(offline.summary, "5 unread items are on this device, including 1 book.")
    XCTAssertNil(offline.problem)
    XCTAssertLessThanOrEqual(most, 3)
    XCTAssertEqual(
      Set(Library(directory: folder).opened("reader").compactMap(\.remoteID)), Set(kept))
  }

  func testOnlyChangedItemsAreDownloadedAgain() async throws {
    add("a1")
    add("a2")
    add("b", Piece(lines: ["One"], units: [0: 0, 1: 0]))
    await sync()
    opened = []
    await sync()
    XCTAssertEqual(opened, [])

    try change("a1") { $0.version = "2" }
    try change("b") {
      $0.version = "2"
      $0.units = [0: 0, 1: 4]
    }
    await sync()
    XCTAssertEqual(opened.sorted(), ["a1", "b#1"])

    opened = []
    clock.addTimeInterval(8 * 24 * 60 * 60)
    await sync()
    XCTAssertEqual(opened.sorted(), ["a1", "a2", "b#0", "b#1"])
  }

  func testAutomaticSyncWaitsFifteenMinutes() async {
    add("a1")
    await sync(manual: false)
    calls = []
    clock.addTimeInterval(14 * 60)
    await sync(manual: false)
    XCTAssertEqual(calls, [])
    clock.addTimeInterval(60)
    await sync(manual: false)
    XCTAssertEqual(calls, ["offlineSync:manifest"])
  }

  func testAPlaceFromAnotherDeviceArrivesWithoutADownload() async throws {
    add("a1")
    add("b", Piece(lines: ["One", "Two", "Three"], units: [0: 0, 1: 0]))
    await sync()
    opened = []
    try change("a1") { $0.place = ["percent": 60.0, "paragraphIndex": 2] }
    try change("b") {
      $0.place = ["unit": 1, "scroll": 40.0, "paragraph": 1, "finishedThrough": 0]
    }
    await sync()
    XCTAssertEqual(opened, [])
    XCTAssertEqual(try copy("a1").position, 2)
    XCTAssertTrue(try copy("b?unit=0").finished)
    XCTAssertEqual(try copy("b?unit=1").position, 1)
    XCTAssertTrue(library.stories.allSatisfy { $0.sync?.pending($0) == false })
  }

  func testChangedTextReplacesACleanCopyAndKeepsThePlace() async throws {
    add("a1")
    await sync()
    let id = try copy("a1").id
    try edit("a1") {
      $0.position = 1
      $0.sync?.position = 1
      $0.audioPosition = 2
    }
    try change("a1") {
      $0.version = "2"
      $0.lines = ["New start", "One", "Two", "Three"]
    }
    await sync()
    let story = try copy("a1")
    XCTAssertEqual(story.id, id)
    XCTAssertEqual(story.paragraphs, ["New start", "One", "Two", "Three"])
    XCTAssertEqual(story.position, 2)
    XCTAssertEqual(story.audioPosition, 3)
    XCTAssertEqual(library.stories.count, 1)
  }

  func testUnsentNoteSurvivesARefreshARemovalAndAClear() async throws {
    add("a1")
    add("a2")
    await sync()
    failing = { path, _ in path == "userNotes:create" ? ReaderError.service : nil }
    try edit("a1") { $0.notes[1] = "Mine" }
    try change("a1") {
      $0.version = "2"
      $0.lines = ["Rewritten"]
    }
    await sync()
    XCTAssertEqual(try copy("a1").paragraphs, ["One", "Two", "Three"])
    XCTAssertEqual(try copy("a1").notes, [1: "Mine"])

    pieces = []
    await sync()
    XCTAssertEqual(kept, ["a1"])
    await offline.clear()
    XCTAssertEqual(kept, ["a1"])
    await offline.turn(false)
    XCTAssertEqual(try copy("a1").notes, [1: "Mine"])
  }

  func testAFinishedItemLeavesButTheReadersOwnDownloadStays() async throws {
    add("a1")
    add("a2")
    add("own")
    _ = try await account.readArticle("own")
    await sync()
    XCTAssertEqual(try copy("own").stamp?.automatic, false)
    let finished = try copy("a2").id
    library.reading = [finished]
    pieces = pieces.filter { $0.id == "a1" }
    await sync()
    XCTAssertEqual(Set(kept), ["a1", "a2", "own"])
    library.reading = []
    await sync()
    XCTAssertEqual(Set(kept), ["a1", "own"])
  }

  func testAFailedListRemovesNothing() async {
    add("a1")
    await sync()
    pieces = []
    failing = { path, _ in path == "offlineSync:manifest" ? ReaderError.service : nil }
    await sync()
    XCTAssertEqual(kept, ["a1"])
    XCTAssertNotNil(offline.problem)
  }

  func testClearLeavesWhatLivesOnlyHere() async throws {
    add("a1")
    add("own")
    _ = try await account.readArticle("own")
    try library.add(Story(title: "Pasted", paragraphs: ["Text"]))
    await sync()
    try edit("own") { $0.drafts = ["1": KeptDraft(words: "Half")] }
    await offline.clear()
    XCTAssertEqual(Set(library.stories.map(\.title)), ["Pasted", "Title own"])
    XCTAssertNil(offline.record.synced)
    XCTAssertTrue(offline.on)
    XCTAssertEqual(
      Set(Library(directory: folder).opened("reader").map(\.title)), ["Pasted", "Title own"])
    try edit("own") { $0.drafts = nil }
    await sync(manual: false)
    XCTAssertEqual(Set(kept), ["a1", "own"])
  }

  func testTurningItOffRemovesOnlyTheAutomaticCopies() async throws {
    XCTAssertTrue(offline.on)
    add("a1")
    add("own")
    _ = try await account.readArticle("own")
    await sync()
    await offline.turn(false)
    XCTAssertEqual(kept, ["own"])
    calls = []
    await sync()
    XCTAssertEqual(calls, [])
    let again = makeAccount()
    XCTAssertFalse(again.offline.on)
    await offline.turn(true)
    await offline.wait()
    XCTAssertEqual(Set(kept), ["a1", "own"])
  }

  func testAnInterruptedDownloadGoesOnWhereItStopped() async throws {
    for id in ["a1", "a2", "a3", "a4", "a5", "a6"] { add(id) }
    failing = { _, id in ["a4", "a5", "a6"].contains(id) ? ReaderError.unreachable : nil }
    await sync()
    XCTAssertEqual(Set(kept), ["a1", "a2", "a3"])
    XCTAssertNil(offline.record.synced)
    XCTAssertEqual(offline.summary, "3 of 6 unread items are on this device.")
    XCTAssertNotNil(offline.problem)

    failing = nil
    opened = []
    offline.stop()
    account = makeAccount()
    await sync(manual: false)
    XCTAssertEqual(opened.sorted(), ["a4", "a5", "a6"])
    XCTAssertEqual(offline.record.kept, 6)
    XCTAssertNil(offline.problem)
  }

  func testABookGoesOnFromTheMissingPart() async throws {
    add("b", Piece(lines: ["One"], units: [0: 0, 1: 0, 2: 0]))
    failing = { [weak self] path, _ in
      path == "readerBootstrap:get" && (self?.opened.count ?? 0) >= 1 ? ReaderError.service : nil
    }
    await sync()
    XCTAssertEqual(kept, ["b?unit=0"])
    XCTAssertEqual(offline.record.failed, 1)
    XCTAssertEqual(offline.record.kept, 0)
    failing = nil
    opened = []
    await sync()
    XCTAssertEqual(opened, ["b#1", "b#2"])
    XCTAssertEqual(offline.record.books, 1)
  }

  func testFailuresWaitLongerEachTimeAndRepeatedOnesStopTheRun() async {
    XCTAssertEqual((1...7).map(OfflineLibrary.wait(after:)), [30, 60, 120, 240, 480, 900, 900])
    for index in 0..<20 { add("a\(index)") }
    failing = { path, _ in path == "readerBootstrap:get" ? ReaderError.service : nil }
    await sync()
    XCTAssertLessThan(calls.filter { $0 == "readerBootstrap:get" }.count, 7)
    calls = []
    await sync(manual: false)
    XCTAssertEqual(calls, [])
  }

  func testOneBadItemDoesNotStopTheOthers() async {
    for id in ["a1", "bad", "a2"] { add(id) }
    failing = { _, id in id == "bad" ? ReaderError.service : nil }
    await sync()
    XCTAssertEqual(Set(kept), ["a1", "a2"])
    XCTAssertEqual(offline.problem, "1 item didn’t download. Marginalia tries again soon.")
    XCTAssertEqual(offline.record.synced, clock)
  }

  func testAnotherAccountStopsTheDownload() async throws {
    for id in ["a1", "a2", "a3", "a4", "a5"] { add(id) }
    arrive = { [weak self] path, id in
      guard let self, path == "readerBootstrap:get", id == "a4" else { return }
      arrive = nil
      account.connected("someone")
      account.scheduled?.cancel()
    }
    offline.sync(manual: true)
    while offline.syncing { await Task.yield() }
    for _ in 0..<200 { await Task.yield() }
    XCTAssertEqual(account.owner, "someone")
    XCTAssertEqual(library.stories, [])
    XCTAssertEqual(offline.record, OfflineLibrary.Record())
    account.connected("reader")
    account.scheduled?.cancel()
    XCTAssertFalse(kept.contains("a4"))
    XCTAssertTrue(library.stories.allSatisfy { $0.accountID == "reader" })
  }

  func testLowDataModeWaits() async {
    add("a1")
    offline.active = true
    offline.network(constrained: true, online: true)
    await sync()
    XCTAssertEqual(calls, [])
    XCTAssertEqual(
      offline.activity,
      "Waiting because Low Data Mode is on. Downloads start when you turn it off.")
    offline.network(constrained: false, online: true)
    await offline.wait()
    XCTAssertEqual(kept, ["a1"])
  }

  func testLicensedBibleTextIsNeverKept() async {
    add("psalm", Piece(lines: ["Words"], licensed: true))
    add("a1")
    await sync()
    XCTAssertEqual(kept, ["a1"])
    XCTAssertNil(offline.problem)
    opened = []
    await sync()
    XCTAssertEqual(opened, [])
  }

  func testADeletedCopyStaysAwayUntilItIsOpenedAgain() async throws {
    add("a1")
    add("b", Piece(lines: ["One"], units: [0: 0, 1: 0]))
    library.onDelete = { [weak self] in self?.offline.decline($0.remoteID) }
    await sync()
    library.delete(try copy("a1").id)
    await offline.remove(book: "b")
    await sync()
    XCTAssertEqual(kept, [])
    XCTAssertEqual(offline.record.total, 0)
    _ = try await account.readArticle("a1")
    try change("a1") { $0.version = "2" }
    await sync()
    XCTAssertEqual(kept, ["a1"])
    XCTAssertEqual(try copy("a1").stamp?.version, "2")
  }

  func testPicturesFollowTheTextAndResume() async throws {
    let record = OfflineLibrary.Record(synced: clock, pictures: ["a1"])
    account.preferences.set(try JSONEncoder().encode(record), forKey: "offlineLibrary-reader")
    add("a1")
    _ = try await account.readArticle("a1")
    account = makeAccount()
    var pictured = [String]()
    offline.keepPictures = { pictured.append($0.remoteID ?? "") }
    calls = []
    await sync(manual: false)
    XCTAssertEqual(pictured, ["a1"])
    XCTAssertEqual(calls, [])
    XCTAssertEqual(offline.record.pictures, [])
  }

  func testTheDeskOffersOnePartOfABook() async throws {
    add("b", Piece(lines: ["One", "Two"], units: [0: 0, 1: 0, 2: 0]))
    try change("b") { $0.place = ["unit": 0, "scroll": 100.0, "finishedThrough": 0] }
    await sync()
    let parts = DeskDeck(stories: library.stories).offers.compactMap { offer in
      library.stories.first { $0.id == offer.id }?.sync?.unit
    }
    XCTAssertEqual(parts, [1])
  }

  func testAnOlderBackgroundSaveNeverReplacesANewerOne() throws {
    let store = try StoryStore(directory: folder.appending(path: "turns"))
    var story = Story(title: "Essay", paragraphs: ["One"])
    story.notes[0] = "Newest"
    try store.commit([story], turn: 2)
    story.notes[0] = "Older"
    try store.commit([story], turn: 1)
    XCTAssertEqual(store.saved.first?.notes[0], "Newest")
  }
}

extension Library {
  fileprivate func opened(_ account: String) -> [Story] {
    activate(account)
    return stories
  }
}
