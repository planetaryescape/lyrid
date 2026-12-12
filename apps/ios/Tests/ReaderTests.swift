import WebKit
import XCTest

@testable import Marginalia

final class ReaderTests: XCTestCase {
  func testExtractsArticleWithoutMenus() throws {
    let url = try XCTUnwrap(URL(string: "https://example.com/essay"))
    let story = try Story.extract(
      """
      <title>Site</title><meta name="author" content="Sam"><nav><p>Menu</p></nav>
      <article><h1>Tea &amp; time</h1><p>Boil <b>water</b>.</p><aside><p>Ad</p></aside>
      <h2>Steep</h2><ul><li><p>Wait.</p></li></ul></article><footer><p>Next</p></footer>
      """, url: url)
    XCTAssertEqual(story.title, "Tea & time")
    XCTAssertEqual(story.author, "Sam")
    XCTAssertEqual(story.paragraphs, ["Boil water.", "Steep", "Wait."])
  }

  func testMainEssayWinsOverUnrelatedCard() throws {
    let story = try Story.extract(
      "<main><p>The full essay appears here.</p></main><article><p>Related</p></article>",
      url: URL(string: "https://example.com")!)
    XCTAssertEqual(story.paragraphs, ["The full essay appears here."])
  }

  func testFlattenedImportWithEntitiesRestoresParagraphs() {
    XCTAssertEqual(
      Story.paragraphs(
        html: "<p>Tea &amp; time.</p><p>Boil water.</p><p>Wait.</p>",
        text: "Tea &amp; time. Boil water. Wait.", title: "Tea"),
      ["Tea & time.", "Boil water.", "Wait."])
  }

  func testLoginWallWithoutTextFails() throws {
    let url = try XCTUnwrap(URL(string: "https://example.com"))
    XCTAssertThrowsError(try Story.extract("<form><p>Sign in</p></form>", url: url))
  }

  func testOfflineCopyRetainsReaderState() throws {
    var story = Story(title: "Essay", paragraphs: Story.split("First\r\n\n Second \nThird"))
    story.marks.insert(2)
    story.notes[2] = "Keep this"
    story.audioPosition = 1
    story.position = 2
    story.favorite = true
    let data = try JSONEncoder().encode(story)
    let saved = try JSONDecoder().decode(Story.self, from: data)
    XCTAssertEqual(saved, story)
    XCTAssertEqual(saved.paragraphs, ["First", "Second", "Third"])
  }

  func testSharedInboxDeduplicatesAndRemovesOnlyConsumedLink() throws {
    let url = try XCTUnwrap(URL(string: "https://example.com/" + UUID().uuidString))
    try Inbox.save(url)
    defer { try? Inbox.remove(url) }
    try Inbox.save(url)
    XCTAssertEqual(try Inbox.links().filter { $0 == url }.count, 1)
    try Inbox.remove(url)
    XCTAssertFalse(try Inbox.links().contains(url))
  }

  func testRejectsNonWebSchemes() throws {
    for value in [
      "file:///private/test", "javascript:alert(1)", "https://user:pass@example.org", "no-scheme",
    ] {
      XCTAssertFalse(try XCTUnwrap(URL(string: value)).isArticle)
    }
  }
}

final class AccountTests: XCTestCase {
  func testSharePreservesQueryAndAnchorWithoutPuttingArticleInRequest() throws {
    let original = try XCTUnwrap(URL(string: "https://example.org/story?one=1+2&two=3#here"))
    let handoff = try XCTUnwrap(AccountReader.handoff(original))
    XCTAssertEqual(handoff.host(), "reader.bhekani.com")
    XCTAssertEqual(handoff.query(), "find=1")
    XCTAssertEqual(handoff.fragment(percentEncoded: false), "article=" + original.absoluteString)
  }

  func testMissingLinkCannotOpenFinder() {
    XCTAssertNil(AccountReader.handoff(URL(fileURLWithPath: "/example")))
  }
}

@MainActor final class SnapshotTests: XCTestCase {
  func testDecoratedBookSectionsKeepTheirIdentityAndText() async throws {
    let reader = AccountReader()
    let url = AccountReader.root.appending(path: "read/book")
    let script = """
      const document = new DOMParser().parseFromString(markup, 'text/html');
      """ + AccountReader.snapshotScript
    for unit in [3, 4] {
      let markup = """
        <article data-reading-id="book" data-reading-unit="\(unit)" data-reading-author="Sam"
          data-reading-source="https://example.org/book">
          <div data-article-body><p>Trade costs <span class="annotation-mark">matter in 2020<sup>1</sup></span> and later.</p>
          <p>Part \(unit)</p></div>
        </article>
        """
      let value = try await reader.browser.callAsyncJavaScript(
        script, arguments: ["markup": markup], in: nil, contentWorld: .defaultClient)
      let fields = try XCTUnwrap(value as? [String: String])
      let copy = try await AccountReader.copy(fields, at: url)
      XCTAssertEqual(copy.remoteID, "book?unit=\(unit)")
      XCTAssertEqual(copy.author, "Sam")
      XCTAssertEqual(copy.url?.host, "example.org")
      XCTAssertEqual(copy.paragraphs, ["Trade costs matter in 2020 and later.", "Part \(unit)"])
    }
  }
}
