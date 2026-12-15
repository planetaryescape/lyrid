import WebKit
import XCTest

@testable import Marginalia

@MainActor final class PageSaveTests: XCTestCase {
  private var directory = URL.temporaryDirectory
  private let link = URL(string: "https://example.com/essay")!
  private let prose = String(repeating: "A patient reader returns to the margin. ", count: 8)

  override func setUp() async throws {
    directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDown() async throws {
    try? FileManager.default.removeItem(at: directory)
  }

  func testSharingFromSafariHandsOverThePage() async throws {
    let plugins = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
    let script = try String(
      contentsOf: plugins.appending(path: "Save.appex/SharePage.js"), encoding: .utf8)
    let page = WebPage()
    for try await _ in page.load(
      html:
        "<title>Journal</title><meta property='og:title' content='An essay | A journal'><script>1</script><article><h1> An essay </h1><p>\(prose)</p><div hidden>secret</div><p style='display:none'>secret</p><form><input value='secret'></form><div contenteditable>secret</div><a href='/notes'>Sources</a><img alt='River' src='/secret'></article>",
      baseURL: link)
    {}
    let shared =
      try await page.callJavaScript(
        script
          + """
          ; return await new Promise((resolve) =>
            ExtensionPreprocessingJS.run({ completionFunction: resolve }));
          """) as? [String: Any]
    XCTAssertEqual(shared?["url"] as? String, link.absoluteString)
    XCTAssertEqual(shared?["title"] as? String, "An essay")
    let html = try XCTUnwrap(shared?["html"] as? String)
    XCTAssertTrue(html.contains(prose))
    XCTAssertFalse(html.contains("<script>"))
    XCTAssertFalse(html.contains("secret"))
    XCTAssertTrue(html.contains("https://example.com/notes"))
    XCTAssertTrue(html.contains("River"))
  }

  func testSavingThePageReplacesTheWaitingLink() async throws {
    let library = Library(directory: directory) { _ in throw ReaderError.blocked }
    await library.fetch(link)
    XCTAssertEqual(library.failures[link], ReaderError.blocked.localizedDescription)
    XCTAssertEqual(library.pending, [link])
    let story = try await library.keep(
      page: "<article><h1>An essay</h1><p>\(prose)</p></article>", at: link, waiting: link)
    XCTAssertEqual(story.title, "An essay")
    XCTAssertEqual(library.stories.map(\.id), [story.id])
    XCTAssertTrue(library.pending.isEmpty)
    XCTAssertNil(library.failures[link])
    XCTAssertEqual(Library(directory: directory).stories.map(\.title), ["An essay"])
  }

  func testBrowserCheckIsNotSavedAsAnArticle() async throws {
    let library = Library(directory: directory) { _ in throw ReaderError.blocked }
    await library.fetch(link)
    do {
      _ = try await library.keep(
        page: "<main><p>We’re verifying your browser</p></main>", at: link, waiting: link)
      XCTFail("Saved a browser check")
    } catch { XCTAssertTrue(error.localizedDescription.contains("isn’t an article")) }
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertEqual(library.pending, [link])
  }

  func testSavingTwiceKeepsOneCopyAndItsNotes() async throws {
    let library = Library(directory: directory)
    let page = "<article><h1>An essay</h1><p>\(prose)</p></article>"
    let first = try await library.keep(page: page, at: link, waiting: link)
    library.stories[0].notes[0] = "Mine"
    let second = try await library.keep(page: page, at: link, waiting: link)
    XCTAssertEqual(second.id, first.id)
    XCTAssertEqual(second.notes[0], "Mine")
    XCTAssertEqual(library.stories.count, 1)
  }

  func testARefusedDownloadIsReadInTheHiddenBrowser() async throws {
    let page = "<article><h1>An essay</h1><p>\(prose)</p></article>"
    for refusal in [ReaderError.blocked, .empty] {
      let story = try await Story.collect(
        link, direct: { _ in throw refusal }, browser: { _ in page })
      XCTAssertEqual(story.title, "An essay")
      XCTAssertEqual(story.url, link)
      await XCTAssertThrowsErrorAsync(
        try await Story.collect(self.link, direct: { _ in throw refusal }, browser: { _ in nil })
      ) { XCTAssertEqual($0 as? ReaderError, refusal) }
    }
    await XCTAssertThrowsErrorAsync(
      try await Story.collect(
        self.link, direct: { _ in throw ReaderError.unavailable },
        browser: { _ in
          XCTFail("A missing page needs no browser")
          return page
        })
    ) { XCTAssertEqual($0 as? ReaderError, .unavailable) }
  }

  func testAPageSharedFromSafariIsReadableWithoutTheNetwork() async throws {
    let inbox = PDFInbox(service: "xyz.planetaryescape.Marginalia.tests.\(UUID().uuidString)")
    let library = Library(directory: directory) { _ in
      XCTFail("The page is already here")
      throw ReaderError.blocked
    }
    try inbox.save(
      SharedPage(url: link, html: "<article><h1>An essay</h1><p>\(prose)</p></article>"))
    try inbox.save(SharedPage(url: link, html: "<p>Verifying your browser</p>"))
    await library.receivePages(from: inbox)
    XCTAssertEqual(library.stories.map(\.title), ["An essay"])
    XCTAssertTrue(try inbox.pending().isEmpty)
    await library.fetch(link)
    XCTAssertNil(library.failures[link])
  }

  func testAccountRecoveryFillsTheFailedLinkWithoutSendingThePage() async throws {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    var calls = [String]()
    account.transport = { _, path, args in
      calls.append(path)
      XCTAssertNil(args["html"])
      if path == "actions/addArticleByUrl:add" {
        return Data(#"{"articleId":"a1","needsText":true}"#.utf8)
      }
      XCTAssertEqual(args["articleId"] as? String, "a1")
      if path == "articleExtraction:saveText" {
        XCTAssertEqual(args["title"] as? String, "Ferry")
        XCTAssertEqual(args["text"] as? String, self.prose.trimmed)
      }
      return Data("null".utf8)
    }
    let id = try await account.keepLink(link) { _ in
      "<h1>Ferry</h1><form>secret</form><p>\(self.prose)</p><script>private</script>"
    }
    XCTAssertEqual(id, "a1")
    XCTAssertEqual(
      calls, ["actions/addArticleByUrl:add", "articleExtraction:saveText", "savedArticles:save"])
  }

  func testRecoveryRefusesAnEmptyPageAndAnAccountSwitch() async throws {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { _, path, _ in
      XCTAssertEqual(path, "actions/addArticleByUrl:add")
      return Data(#"{"articleId":"a1","needsText":true}"#.utf8)
    }
    do {
      _ = try await account.keepLink(link) { _ in "<main>Just a moment</main>" }
      XCTFail("Saved the browser check")
    } catch is Refusal {}
    do {
      _ = try await account.keepLink(link) { _ in
        account.owner = "second"
        return "<article><p>\(self.prose)</p></article>"
      }
      XCTFail("Sent the first account’s text to the second account")
    } catch ReaderError.login {}
  }

  func testPublisherArticleCanBeSavedAndReopenedOffline() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_PUBLISHER_CHECK"] == "1")
    let url = try XCTUnwrap(
      URL(
        string:
          "https://adventistbiblicalresearch.org/articles/the-role-of-gods-moral-law-including-sabbath-in-the-new-covenant"
      ))
    let story = try await Story.collect(url)
    XCTAssertGreaterThan(story.wordCount, 10_000)
    XCTAssertTrue(story.title.localizedCaseInsensitiveContains("covenant"), story.title)
    let shelf = Library(directory: directory)
    try shelf.add(story)
    XCTAssertEqual(Library(directory: directory).stories.first?.paragraphs, story.paragraphs)
  }

  func testRefusedPagesAreDistinctFromMissingOnes() {
    for status in [401, 403, 429, 503] {
      XCTAssertEqual(ReaderError(status: status), .blocked)
    }
    for status in [404, 410, 500] { XCTAssertEqual(ReaderError(status: status), .unavailable) }
  }
}
