import CoreSpotlight
import XCTest

@testable import Marginalia

@MainActor final class EntranceTests: XCTestCase {
  private var directory = URL.temporaryDirectory
  private var suite = ""
  private var preferences = UserDefaults.standard

  override func setUp() async throws {
    directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    suite = UUID().uuidString
    preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
  }

  override func tearDown() async throws {
    preferences.removePersistentDomain(forName: suite)
    try? FileManager.default.removeItem(at: directory)
  }

  private func entrance(_ library: Library, index: SpotlightIndex = RecordedIndex())
    -> DeskEntrance
  {
    DeskEntrance(
      library: library, player: Narrator(), door: DeskDoor(), preferences: preferences,
      spotlight: SpotlightShelf(
        index: index, file: directory.appending(path: "Spotlight.json"), build: "8"))
  }

  func testEveryErrandSurvivesItsLink() throws {
    let id = UUID()
    for errand in [
      DeskErrand.desk, .resume, .listen(nil), .listen(id), .time(5), .time(30), .story(id), .pdf,
      .saved(URL(string: "https://example.com/a?b=c&d=e#f")!),
    ] {
      XCTAssertEqual(errand.url.scheme, "lyrid")
      XCTAssertEqual(DeskErrand(errand.url), errand, errand.url.absoluteString)
    }
    XCTAssertEqual(DeskErrand(try XCTUnwrap(URL(string: "marginalia://resume"))), .resume)
    XCTAssertEqual(DeskErrand(try XCTUnwrap(URL(string: "marginalia://desk?minutes=10"))), .time(10))
    for text in [
      "lyrid://story/nope", "lyrid://saved?url=javascript:alert(1)", "lyrid://desk?minutes=7", "lyrid://account",
      "marginalia://story/nope", "marginalia://saved?url=javascript:alert(1)", "marginalia://desk?minutes=7", "marginalia://account",
      "https://reader.bhekani.com/story/\(id)",
    ] {
      XCTAssertNil(DeskErrand(try XCTUnwrap(URL(string: text))), text)
    }
  }

  func testHomeScreenActionsInTheAppAreValidErrands() throws {
    let items = try XCTUnwrap(
      Bundle.main.infoDictionary?["UIApplicationShortcutItems"] as? [[String: String]])
    let errands = try items.map { item in
      let link = try XCTUnwrap(item["UIApplicationShortcutItemType"].flatMap(URL.init(string:)))
      return try XCTUnwrap(DeskErrand(link))
    }
    XCTAssertEqual(errands, [.resume, .listen(nil), .time(10), .pdf])
  }

  func testGlanceShowsThePieceInProgressAndItsRemainingTime() {
    let long = Array(repeating: Array(repeating: "word", count: 210).joined(separator: " "), count: 10)
    var reading = Story(title: "Reading", paragraphs: long, author: "Ada")
    reading.position = 5
    let newest = Story(title: "Newest", paragraphs: ["Short"])
    let glance = DeskEntrance.glance([newest, reading], lastRead: reading.id.uuidString)
    XCTAssertEqual(glance.current?.title, "Reading")
    XCTAssertEqual(glance.current?.source, "Ada")
    XCTAssertEqual(glance.current?.minutes, 5)
    XCTAssertEqual(glance.current?.progress, 0.5)
    XCTAssertEqual(DeskEntrance.glance([newest], lastRead: "").current?.progress, 0)
    var finished = newest
    finished.finished = true
    XCTAssertNil(DeskEntrance.glance([finished], lastRead: "").current)
  }

  func testAccountArticleWaitsForTheAccountThenOpens() throws {
    let library = Library(directory: directory)
    library.activate("me")
    let story = Story(title: "Mine", paragraphs: ["A"], remoteID: "mine", accountID: "me")
    try library.insert([story])
    preferences.set("me", forKey: "downloadOwner")
    preferences.set(story.id.uuidString, forKey: "lastRead")
    let cold = Library(directory: directory)
    let entrance = entrance(cold)
    for id in [nil, story.id] {
      guard case .locked = entrance.find(id) else { return XCTFail("Expected a locked article") }
      XCTAssertEqual(try entrance.listen(id), .locked)
    }
    cold.activate("me")
    guard case .found(let found) = entrance.find(story.id) else { return XCTFail("Expected a copy") }
    XCTAssertEqual(found.title, "Mine")
    preferences.removeObject(forKey: "downloadOwner")
    cold.activate(nil)
    guard case .empty = entrance.find(story.id) else { return XCTFail("Expected nothing") }
    XCTAssertEqual(try entrance.listen(nil), .empty)
  }

  func testSpotlightFollowsChangesAndForgetsAccountArticlesOnSignOut() async throws {
    let index = RecordedIndex()
    let library = Library(directory: directory)
    library.activate("me")
    preferences.set("me", forKey: "downloadOwner")
    let local = Story(title: "Local", paragraphs: ["A"])
    var mine = Story(title: "Mine", paragraphs: ["B"], remoteID: "b", accountID: "me")
    mine.notes[0] = "A thought"
    try library.insert([local, mine])
    let entrance = entrance(library, index: index)
    await entrance.refresh()
    var added = await index.added
    XCTAssertEqual(Set(added), [local.id.uuidString, mine.id.uuidString])
    await entrance.refresh()
    added = await index.added
    XCTAssertEqual(added.count, 2)

    library.activate(nil)
    await entrance.refresh()
    var removed = await index.removed
    XCTAssertTrue(removed.isEmpty)

    preferences.removeObject(forKey: "downloadOwner")
    await entrance.refresh()
    removed = await index.removed
    XCTAssertEqual(removed, [mine.id.uuidString])
  }

  func testALostRecordClearsTheWholeIndexFirst() async throws {
    let index = RecordedIndex()
    let shelf = SpotlightShelf(
      index: index, file: directory.appending(path: "Spotlight.json"), build: "8")
    try await shelf.update([])
    try await shelf.update([])
    let cleared = await index.cleared
    XCTAssertEqual(cleared, 1)
  }

  func testArticlesFromAnInterruptedUpdateAreStillRemoved() async throws {
    let index = RecordedIndex()
    let shelf = SpotlightShelf(
      index: index, file: directory.appending(path: "Spotlight.json"), build: "8")
    let story = Story(title: "Mine", paragraphs: ["A"])
    await index.interrupt(true)
    await XCTAssertThrowsErrorAsync(try await shelf.update([story])) { _ in }
    await index.interrupt(false)
    try await shelf.update([])
    let removed = await index.removed
    XCTAssertEqual(removed, [story.id.uuidString])
  }

  func testSpotlightUpdatesFinishInOrder() async throws {
    let index = RecordedIndex(delay: .milliseconds(50))
    let shelf = SpotlightShelf(
      index: index, file: directory.appending(path: "Spotlight.json"), build: "8")
    let story = Story(title: "Mine", paragraphs: ["A"])
    let first = Task { try await shelf.update([story]) }
    try await Task.sleep(for: .milliseconds(10))
    try await shelf.update([])
    try await first.value
    let removed = await index.removed
    XCTAssertEqual(removed, [story.id.uuidString])
  }

  func testASavedShortcutKeepsALockedArticleWithoutItsTitle() {
    let story = Story(title: "Mine", paragraphs: ["A"])
    let gone = UUID()
    let locked = StoryQuery.entities([story.id, gone], in: [story], settled: false)
    XCTAssertEqual(locked.map(\.id), [story.id, gone])
    XCTAssertEqual(locked.map(\.title), ["Mine", "Locked article"])
    XCTAssertEqual(
      StoryQuery.entities([story.id, gone], in: [story], settled: true).map(\.id), [story.id])
  }

  func testSpotlightItemCarriesNotesAndText() {
    var story = Story(title: "Tea", paragraphs: ["Steam rises."], author: "Ada")
    story.notes[0] = "Try oolong"
    let item = SpotlightShelf.item(story)
    XCTAssertEqual(item.uniqueIdentifier, story.id.uuidString)
    XCTAssertEqual(item.domainIdentifier, "device")
    XCTAssertEqual(item.attributeSet.title, "Tea")
    XCTAssertEqual(item.attributeSet.authorNames, ["Ada"])
    XCTAssertEqual(item.attributeSet.textContent, "Try oolong\nSteam rises.")
  }

  func testGlanceReachesTheWidgetThroughTheSharedKeychain() throws {
    let before = DeskGlance.read()
    let glance = DeskGlance(
      current: DeskGlance.Piece(id: UUID(), title: "T", source: "S", minutes: 4, progress: 0.2))
    try glance.write()
    XCTAssertEqual(DeskGlance.read(), glance)
    try DeskGlance().write()
    XCTAssertNil(DeskGlance.read().current)
    try before.write()
  }
}

private actor RecordedIndex: SpotlightIndex {
  var added = [String]()
  var removed = [String]()
  var cleared = 0
  private var interrupted = false
  private let delay: Duration

  init(delay: Duration = .zero) { self.delay = delay }

  func interrupt(_ value: Bool) { interrupted = value }
  func clear() async throws { cleared += 1 }
  func add(_ items: [CSSearchableItem]) async throws {
    try await Task.sleep(for: delay)
    if interrupted { throw ReaderError.service }
    added += items.map(\.uniqueIdentifier)
  }
  func remove(_ ids: [String]) async throws { removed += ids }
}
