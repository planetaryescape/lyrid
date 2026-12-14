import XCTest

@MainActor final class ReaderJourneys: JourneyCase {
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
    XCTAssertTrue(question.staticTexts["Couldn’t open this article"].waitForExistence(timeout: 10))
    picture("turn-failed")
    XCTAssertTrue(question.buttons["Try again"].exists)
    answer("Cancel")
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

  func testAPartReadArticleOpensAtItsPlaceAndJumpsCanBeUndone() throws {
    try start()
    read()
    let first = app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "Every harbour keeps two records")
    ).firstMatch
    let listen = app.buttons["Listen"].firstMatch
    settled("place-opened")
    XCTAssertFalse(listen.exists && listen.isHittable, "It opened at the beginning")
    let place = app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "Day 4.")
    ).firstMatch
    XCTAssertTrue(place.exists && place.isHittable, "It opened past the saved place")
    option("Rate this article")
    let back = app.buttons["Back to ¶13"].firstMatch
    XCTAssertTrue(back.waitForExistence(timeout: 6), "There is no way back")
    settled("place-jumped")
    back.tap()
    XCTAssertTrue(back.waitForNonExistence(timeout: 6))
    picture("place-returned")
    XCTAssertFalse(first.exists && first.isHittable, "It went back to the beginning")
  }

  func testMarginNotesCanBeCopiedSteppedAndAdded() throws {
    try start(failing: "alongside:requestAhead")
    read()
    passage("The ridge road kept the same kind").tap()
    see("In the margin")
    tap("Copy this note")
    see("Copied")
    settled("annotation-copied")
    let next = app.buttons["Next note"].firstMatch
    (next.isEnabled ? next : app.buttons["Previous note"].firstMatch).tap()
    settled("annotation-stepped")
    app.navigationBars["In the margin"].buttons["Done"].tap()
    option("More margin notes")
    see("more notes in the margin", 12)
    XCTAssertTrue(
      app.navigationBars.staticTexts["The harbour that learned to listen"].exists,
      "The bar lost the title")
    settled("annotation-more")
  }

  func testAWordIsDefinedInsideTheApp() throws {
    try start()
    read()
    passage("Every harbour keeps two records").tap()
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
    answer("Cancel")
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
    XCTAssertTrue(question.waitForExistence(timeout: 6))
    settled("discard")
    answer("Discard")
    see("How much time do you have?")
  }
}
