import XCTest

@testable import Marginalia

final class ScriptureTests: XCTestCase {
  private let page = """
    <div><h3 class="s">The shepherd</h3><div class="q1"><span class="yv-v" v="1"></span><span class="yv-vlbl">1</span>Synthetic first line,</div>
    <div class="q2">second line.<span class="yv-n f">A footnote</span></div>
    <div class="p"><span class="yv-v" v="2"></span><span class="yv-vlbl">2</span>Synthetic two. <span class="yv-v" v="3-4"></span><span class="yv-vlbl">3-4</span>Joined.</div></div>
    """

  func testVersesKeepPoetryHeadingsAndNotesApart() {
    let verses = EditionText.verses(page, reference: "Psalm 23")
    XCTAssertEqual(
      verses,
      [
        EditionVerse(
          places: ["23.1"], heading: "The shepherd",
          text: "Synthetic first line,\nsecond line.", notes: ["A footnote"]),
        EditionVerse(places: ["23.2"], heading: nil, text: "Synthetic two.", notes: []),
        EditionVerse(places: ["23.3", "23.4"], heading: nil, text: "Joined.", notes: []),
      ])
    XCTAssertEqual(verses.map(\.label), ["1", "2", "3–4"])
  }

  func testDisplayedVersesMatchTheStudyTextByVerse() {
    let matched = EditionText.matched(
      EditionText.verses(page, reference: "Psalms 23"),
      to: ["23:1 Study one", "23:2 Study two", "23:3 Study three", "23:4 Study four"])
    XCTAssertEqual(matched.keys.sorted(), [0, 1, 2])
    XCTAssertEqual(matched[2]?.text, "Joined.")
  }

  func testVersesMarkedByNameAreRead() {
    let html =
      "<p><span data-usfm='JHN.3.16'>Named verse.</span> <span data-usfm='JHN.3.17'>Next.</span></p>"
    XCTAssertEqual(
      EditionText.verses(html, reference: "John 3:16-17").map(\.places), [["3.16"], ["3.17"]])
  }

  func testChapterStepsCrossBooksAndStopAtTheEnds() throws {
    XCTAssertEqual(BibleBook.all.count, 66)
    XCTAssertEqual(BibleBook.all.map(\.chapters).reduce(0, +), 1189)
    let john = try XCTUnwrap(BiblePlace("John 1"))
    XCTAssertEqual(john.previous, "Luke 24")
    XCTAssertEqual(john.next, "John 2")
    XCTAssertEqual(BiblePlace("Psalms 23-24")?.next, "Psalms 25")
    XCTAssertEqual(BiblePlace("Song of Songs 8:1-4")?.next, "Isaiah 1")
    XCTAssertNil(BiblePlace("Genesis 1")?.previous)
    XCTAssertNil(BiblePlace("Revelation 22")?.next)
    XCTAssertNil(BiblePlace("John 22"))
    XCTAssertNil(BiblePlace("Hezekiah 1"))
  }
}

@MainActor final class EditionDisplayTests: XCTestCase {
  func testLicensedTextNeverEntersTheSavedCopy() throws {
    let json = """
      {"article":{"_id":"a","title":"John 3:16","content":"3:16 Study words here","bible":{"reference":"John 3:16","translation":"web","copyright":"WEB","displayVersionId":111}},"isBook":false}
      """
    let story = try JSONDecoder().decode(AccountArticle.self, from: Data(json.utf8))
      .download(for: "reader")
    XCTAssertEqual(story.paragraphs, ["3:16 Study words here"])
    XCTAssertEqual(story.scripture?.displayVersionId, 111)
  }

  func testOnlyCurrentEditionsWithPublisherCreditsCanOpen() {
    func pane(
      _ id: Int, _ notice: String = "Used by permission.",
      _ link: String = "https://www.lockman.org/"
    ) -> EditionPane {
      EditionPane(
        id: id, title: "Edition", abbreviation: "T", language: nil, reference: "John 3:16",
        html: "<p>Test</p>", copyright: notice, publisher: "Publisher", publisherUrl: link)
    }
    func valid(_ panes: [EditionPane], for ids: [Int], token: String = "current") -> Bool {
      EditionDisplay.Reading(panes: panes, token: token).permitsDisplay(ids, token: "current")
    }
    let bsb = pane(3034, "Public domain", "https://www.bible.com/versions/3034")
    for id in [100, 2692, 1588, 89, 103] {
      XCTAssertTrue(valid([bsb, pane(id)], for: [id, 3034]))
      XCTAssertFalse(valid([pane(id, "    ")], for: [id]))
      XCTAssertFalse(
        valid([pane(id, "Used by permission.", "https://lockman.org.example.com/")], for: [id]))
    }
    XCTAssertFalse(valid([bsb], for: [3034, 100]))
    XCTAssertFalse(valid([pane(100)], for: [2692]))
    XCTAssertFalse(valid([bsb], for: [3034], token: "previous"))
    XCTAssertFalse(valid([pane(111)], for: [111]))
    XCTAssertFalse(valid([pane(3034, "Credit", "file:///test")], for: [3034]))
  }

  func testIncompleteCreditsLeaveTheStudyTextAvailable() async {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "reader"
    account.transport = { _, _, args in
      try JSONSerialization.data(withJSONObject: [
        "panes": [], "token": try XCTUnwrap(args["displayToken"]),
      ])
    }
    var story = Story(title: "John 3:16", paragraphs: ["3:16 Study"])
    story.scripture = Scripture(reference: "John 3:16", displayVersionId: 100)
    let display = EditionDisplay()
    await display.show(story, with: account)
    XCTAssertNil(display.primary)
    XCTAssertTrue(display.verses.isEmpty)
    XCTAssertFalse(display.loading)
    XCTAssertTrue(display.problem?.contains("World English Bible") == true)
    XCTAssertEqual(story.paragraphs, ["3:16 Study"])
  }

  func testAnEditionThatCannotOpenSaysWhyAndShowsNothing() async {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "reader"
    account.transport = { _, _, _ in throw Refusal(reason: "Choose another translation.") }
    var story = Story(title: "John 3:16", paragraphs: ["3:16 Study"])
    story.scripture = Scripture(reference: "John 3:16", displayVersionId: 2692)
    let display = EditionDisplay()
    await display.show(story, with: account)
    XCTAssertNil(display.primary)
    XCTAssertTrue(display.verses.isEmpty)
    XCTAssertEqual(display.problem, "Choose another translation.")
  }
}
