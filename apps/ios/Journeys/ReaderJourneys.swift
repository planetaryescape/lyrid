import XCTest

@MainActor final class ReaderJourneys: JourneyCase {
  private func read() {
    tap("20 minutes")
    tap("Read now")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 12))
  }

  func testABookOpensAtItsChapters() throws {
    try start()
    tab("Library")
    see("The unmarked valley").tap()
    settled("chapters")
    tap("The unmarked bridge")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 12))
    settled("book")
    option("Chapters")
    settled("book-chapters")
  }

  func testABiblePassageOpensWithItsStudies() throws {
    try start(scene: "bible")
    read()
    settled("passage")
    tap("Study this passage")
    settled("study")
    tap("Done")
    tap("Word study")
    settled("word-study")
  }

  func testAChapterThatWillNotOpenSaysSoInTheReader() throws {
    try start(scene: "bible", failing: "actions/bible:openReading")
    read()
    tap("Next chapter")
    XCTAssertTrue(app.alerts["Couldn’t open this article"].waitForExistence(timeout: 10))
    picture("turn-failed")
    XCTAssertTrue(app.alerts.buttons["Try again"].exists)
    app.alerts.buttons["Cancel"].tap()
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 6))
  }

  func testAQuestionGetsAnAnswerThatCanBeKept() throws {
    try start()
    read()
    option("Ask the article")
    write("Why were the keepers fined?", in: "Ask about the whole article")
    tap("Ask")
    see("The table was printed for the quay")
    settled("answer")
    tap("Keep")
    settled("answer-kept")
  }

  func testAWordIsDefinedInsideTheApp() throws {
    try start()
    read()
    see("Every harbour keeps two records").tap()
    settled("margin-account")
    tap("Define")
    settled("define")
  }

  func testEveryArticlePanelIsInTheme() throws {
    try start()
    read()
    app.swipeUp()
    settled("article-below")
    option("Map and search")
    settled("find")
    tap("Close")
    tap("Listen")
    settled("listening")
    app.alerts.buttons["Cancel"].tap()
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].isHittable)
  }

  func testTheDeskFindsATopicAndTheMapOpens() throws {
    try start()
    write("harbour\n", in: "Find an article by topic, or paste a link")
    settled("topic")
    tab("Notes")
    settled("ideas")
    app.navigationBars.buttons["Notes list"].tap()
    settled("notes-list")
  }

  func testAddingAnArticleAsksBeforeItDiscards() throws {
    try start()
    app.navigationBars.buttons["Add"].tap()
    tap("Add link or text")
    app.segmentedControls.buttons["Text"].tap()
    app.textFields["Title"].tap()
    app.textFields["Title"].typeText("Tea")
    app.navigationBars.buttons["Cancel"].tap()
    XCTAssertTrue(app.buttons["Discard"].waitForExistence(timeout: 6))
    settled("discard")
    app.buttons["Discard"].tap()
    see("How much time do you have?")
  }
}
