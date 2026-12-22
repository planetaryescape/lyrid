import XCTest

@testable import Marginalia

@MainActor final class WayOnTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
  }

  private func waiting(_ id: String, note: String = "Note") -> Story {
    Story(
      title: id, paragraphs: ["Line"], remoteID: id, accountID: "a", sync: ReaderSync(article: id),
      notes: [0: note])
  }

  func testEachReasonLeadsToTheScreenThatFixesIt() {
    XCTAssertEqual(WayOn(ReaderError.login.rawValue), .signIn)
    XCTAssertEqual(WayOn(ReaderError.companion.rawValue), .signIn)
    XCTAssertEqual(WayOn(ReaderError.device.rawValue), .settings(.services))
    XCTAssertEqual(
      WayOn(Refusal(reason: "Enable Bible reading in Your account first.").reason),
      .settings(.reading))
    XCTAssertNil(WayOn(ReaderError.unreachable.rawValue))
  }

  func testAMissingServiceLeadsStraightToWhereItIsConnected() {
    let places: [(String, SettingsPage?, String)] = [
      ("Connect an AI provider in Your account for Study.", .services, "Connect a service"),
      (
        "Search needs an OpenAI or OpenRouter key. Add one in Your account.", .services,
        "Connect a service"
      ),
      (
        "Your OpenRouter key was refused. Check it in Your account.", .services, "Open AI services"
      ),
      (
        "Connect xAI in Your account or choose another voice.", .voices, "Connect a service"
      ),
      (
        "The study could not start. Check in Settings that Bible reading is on and an AI provider is connected, then try again.",
        nil, "Open Settings"
      ),
    ]
    for (sentence, page, title) in places {
      let reason = Refusal(reason: sentence).reason
      XCTAssertEqual(WayOn(reason), .settings(page), sentence)
      XCTAssertEqual(WayOn.title(reason, page), title, sentence)
    }
    XCTAssertEqual(WayOn(ReaderError.companion.rawValue), .signIn)
  }

  func testTheWebsitesNameForSettingsNeverReachesTheReader() {
    XCTAssertEqual(
      Refusal(reason: "Connect an AI provider in Your account for Study.").localizedDescription,
      "Connect an AI provider in Settings for Study.")
  }

  func testSystemErrorsBecomeASentence() {
    XCTAssertEqual(CocoaError(.fileReadCorruptFile).plain, ReaderError.service.rawValue)
    XCTAssertEqual(URLError(.notConnectedToInternet).plain, ReaderError.unreachable.rawValue)
    XCTAssertEqual(StoreFault(detail: "no such table: stories").plain, ReaderError.service.rawValue)
    XCTAssertEqual(PDFReadError.scanned.plain, PDFReadError.scanned.rawValue)
  }

  func testAnAnswerTheAppCannotReadIsNotShownRaw() async {
    reader.transport = { _, _, _ in Data("{}".utf8) }
    do {
      let _: [String] = try await reader.query("x")
      XCTFail("The reply was accepted.")
    } catch { XCTAssertEqual(error as? ReaderError, .service) }
  }

  func testARemovedArticleIsToldOnceAndOthersStillSync() async throws {
    try library.insert([waiting("gone"), waiting("kept")])
    var unit = library.stories[0]
    unit.sync?.unit = 0
    unit.sync?.unitKey = "k"
    library.stories[0] = unit
    let lost = try XCTUnwrap(unit.remoteID)
    var asked = 0
    reader.transport = { kind, path, args in
      if path == "readerBootstrap:get" {
        asked += 1
        XCTAssertEqual(args["articleId"] as? String, lost)
        return Data("null".utf8)
      }
      return Data((kind == "query" ? "[]" : #""n""#).utf8)
    }
    await reader.flush()
    XCTAssertEqual(reader.syncIssue, ReaderError.gone.rawValue)
    await reader.flush()
    XCTAssertEqual(asked, 1)
    XCTAssertNil(reader.syncIssue)
    XCTAssertEqual(library.stories.count, 2)
  }

  func testOpeningARemovedArticleSaysSo() async {
    reader.transport = { _, _, _ in Data("null".utf8) }
    do {
      _ = try await reader.readArticle("x")
      XCTFail("A removed article opened.")
    } catch { XCTAssertEqual(error as? ReaderError, .gone) }
  }

  func testAnEndedSessionKeepsTheOpenCopyAndSigningOutHidesIt() async throws {
    try library.add(waiting("article"))
    reader.connected(nil)
    XCTAssertTrue(reader.signedOut)
    XCTAssertEqual(reader.offlineOwner, "a")
    XCTAssertEqual(library.stories.map(\.title), ["article"])
    library.stories[0].notes[0] = "Written while signed out"
    library.save()
    reader.connected("a")
    reader.scheduled?.cancel()
    XCTAssertFalse(reader.signedOut)
    XCTAssertEqual(library.stories[0].notes[0], "Written while signed out")
    reader.connected(nil, leaving: true)
    XCTAssertNil(reader.offlineOwner)
    XCTAssertTrue(library.stories.isEmpty)
  }

  func testWordsFromBothCopiesSurviveWhenDownloadsOpenAgain() async throws {
    let place = folder.appending(path: "away")
    var stored = waiting("article")
    stored.notes = [0: "Stored", 1: "Both, first"]
    let first = Library(directory: place)
    first.activate("a")
    try first.add(stored)
    let file = place.appending(path: "Library.sqlite")
    let aside = folder.appending(path: "aside.sqlite")
    let good = try Data(contentsOf: file)
    try good.write(to: aside)
    try Data(repeating: 7, count: 4096).write(to: file)
    let library = Library(directory: place)
    XCTAssertNotNil(library.loadFailure)
    library.activate("a")
    var held = waiting("article")
    held.notes = [1: "Both, second", 2: "Held"]
    try library.add(held)
    try good.write(to: file)
    await library.receive()
    XCTAssertNil(library.loadFailure)
    XCTAssertEqual(library.stories.map(\.id), [held.id])
    XCTAssertEqual(library.stories[0].notes, held.notes)
    XCTAssertEqual(library.twins.map(\.notes), [stored.notes])
    let reopened = Library(directory: place)
    reopened.activate("a")
    XCTAssertEqual(reopened.stories.map(\.notes), [held.notes])
    XCTAssertEqual(reopened.twins.map(\.notes), [stored.notes])
  }

  func testAccountReadingWorksWhenDownloadsWillNotOpen() async throws {
    let broken = folder.appending(path: "broken")
    try FileManager.default.createDirectory(at: broken, withIntermediateDirectories: true)
    let file = broken.appending(path: "Library.sqlite")
    let damaged = Data(repeating: 7, count: 4096)
    try damaged.write(to: file)
    let library = Library(directory: broken)
    XCTAssertFalse(try XCTUnwrap(library.loadFailure).contains("sql"))
    library.activate("a")
    try library.add(waiting("article"))
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertThrowsError(try library.add(Story(title: "Local", paragraphs: ["Text"])))
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertEqual(try Data(contentsOf: file), damaged)
    try FileManager.default.removeItem(at: file)
    await library.receive()
    XCTAssertNil(library.loadFailure)
    XCTAssertEqual(library.stories.map(\.title), ["article"])
    let reopened = Library(directory: broken)
    reopened.activate("a")
    XCTAssertEqual(reopened.stories.map(\.title), ["article"])
  }

  func testSourceTroubleIsASentenceWithTheRightNextStep() {
    func feed(_ error: String?) -> FeedSubscription {
      FeedSubscription(
        _id: "f", title: "F", url: "", isActive: true, lastFetchedAt: nil, checkingSince: nil,
        articleCount: nil, checkRun: nil, lastError: error)
    }
    XCTAssertNil(feed(nil).trouble)
    XCTAssertEqual(
      feed("Feed returned 404").trouble,
      "This feed is no longer at this address. Find its new address, or unsubscribe.")
    XCTAssertFalse(feed("getaddrinfo ENOTFOUND").trouble!.contains("ENOTFOUND"))
    func readwise(_ error: String) -> FeedReadwise {
      FeedReadwise(
        connected: true, source: "saved", last4: nil, error: error, checkedAt: nil, syncedAt: nil,
        pendingAnnotations: nil, progress: nil)
    }
    XCTAssertTrue(readwise("Readwise returned 401").refused)
    XCTAssertFalse(readwise("Readwise returned 503").refused)
  }

  func testAServerFaultIsNotCalledAWrongPassword() async {
    let form = SignInForm()
    form.step = .password
    form.email = "me@example.com"
    form.password = "right"
    reader.door = { _, _, _ in DoorReply(status: 502, body: Data()) }
    _ = await form.submit(reader)
    XCTAssertEqual(form.problem, ReaderError.service.rawValue)
  }

  func testANewAccountIsNotCreatedTwiceWhenTheLibraryIsSlow() async {
    let form = SignInForm()
    form.step = .join
    form.name = "Sam"
    form.email = "sam@example.com"
    form.password = "a long password"
    reader.owner = nil
    var knocks = 0
    reader.door = { _, _, _ in
      knocks += 1
      return DoorReply(status: 200, body: Data("{}".utf8))
    }
    let first = await form.submit(reader)
    XCTAssertFalse(first)
    XCTAssertTrue(form.waiting)
    reader.owner = "sam"
    let second = await form.submit(reader)
    XCTAssertTrue(second)
    XCTAssertEqual(knocks, 1)
  }

  func testOneMessageCoversAReadingRoomThatCannotLoad() {
    let trouble = RoomTrouble()
    trouble.failed = ["a", "b"]
    XCTAssertFalse(trouble.widespread)
    trouble.failed.insert("c")
    XCTAssertTrue(trouble.widespread)
  }
}
