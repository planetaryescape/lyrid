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

  func testAWideScreenKeepsNotesBesideTheTextAndFollowsTheKeyboard() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only for iPad")
    XCUIDevice.shared.orientation = .landscapeLeft
    defer { XCUIDevice.shared.orientation = .portrait }
    try start()
    see("How much time do you have?")
    app.typeKey("2", modifierFlags: .command)
    see("Up next")
    app.typeKey("1", modifierFlags: .command)
    see("How much time do you have?")
    app.typeKey("/", modifierFlags: .command)
    see("Your reading room")
    settled("keys")
    app.buttons["Done"].firstMatch.tap()
    read()
    let beside = app.descendants(matching: .any)["beside"].firstMatch
    XCTAssertTrue(beside.waitForExistence(timeout: 8), "There are no notes beside the text")
    let text = passage("A gauge is precise")
    XCTAssertGreaterThan(beside.frame.minX, text.frame.maxX)
    settled("wide-reader")
    let map = app.descendants(matching: .any)["paragraph-map"].firstMatch
    XCTAssertTrue(map.exists, "There is no paragraph map")
    XCTAssertLessThan(map.frame.maxX, text.frame.minX)
    app.typeKey("m", modifierFlags: [])
    see("In the margin")
    app.navigationBars["In the margin"].buttons["Done"].tap()
    app.typeKey("j", modifierFlags: [])
    app.typeKey("j", modifierFlags: [])
    settled("wide-cursor")
    app.typeKey("d", modifierFlags: [])
    settled("wide-define")
    app.buttons["Done"].firstMatch.tap()
    map.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.9)).tap()
    settled("wide-jumped")
    XCUIDevice.shared.orientation = .portrait
    settled("tall-reader")
    XCTAssertTrue(app.descendants(matching: .any)["beside"].firstMatch.exists)
    write("Does a mud map help, or a sound?", in: "What stayed with you?")
    let typed = NSPredicate(format: "value CONTAINS %@", "Does a mud map help, or a sound?")
    XCTAssertTrue(
      app.descendants(matching: .any).matching(typed).firstMatch.waitForExistence(timeout: 4),
      "A shortcut took a letter while typing")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].isHittable)
    settled("typed")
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
    option("Listen from here")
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
