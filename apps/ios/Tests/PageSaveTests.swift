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
    try FileManager.default.removeItem(at: directory)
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

  func testRefusedPagesAreDistinctFromMissingOnes() {
    for status in [401, 403, 429, 503] {
      XCTAssertEqual(ReaderError(status: status), .blocked)
    }
    for status in [404, 410, 500] { XCTAssertEqual(ReaderError(status: status), .unavailable) }
  }
}
