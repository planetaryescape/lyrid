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
    XCTAssertTrue(question.staticTexts["Couldn’t open this passage"].waitForExistence(timeout: 10))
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
    tapPassage("The ridge road kept the same kind")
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
    option("Replace margin notes…")
    XCTAssertTrue(question.staticTexts["Write new margin notes?"].waitForExistence(timeout: 6))
    settled("notes-replace")
    answer("Keep these")
    tapPassage("The ridge road kept the same kind")
    tap("Hide this note")
    XCTAssertTrue(question.staticTexts["Hide this note?"].waitForExistence(timeout: 6))
    settled("note-hide")
    answer("Cancel")
    see("In the margin")
  }

  func testNotesStayOpenBesideTheArticle() throws {
    try start()
    read()
    option("Notes")
    see("About the whole article")
    settled("notes-open")
    let article = app.navigationBars.buttons["Reading style"].firstMatch
    XCTAssertTrue(article.isHittable, "The notes block the article")
    closeNotes()
    XCTAssertTrue(article.isHittable, "Closing the notes left the article")
  }

  func testAWideScreenKeepsNotesBesideTheTextAndFollowsTheKeyboard() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only for iPad")
    XCUIDevice.shared.orientation = .landscapeLeft
    defer { XCUIDevice.shared.orientation = .portrait }
    try start()
    see("20 minutes")
    settled("wide-desk")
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
    let roomForMap = text.frame.minX - app.frame.minX >= 96
    XCTAssertEqual(map.exists, roomForMap, "The map needs a clear left margin")
    if roomForMap { XCTAssertLessThan(map.frame.maxX, text.frame.minX) }
    app.typeKey("j", modifierFlags: [])
    app.typeKey("j", modifierFlags: [])
    settled("wide-cursor")
    tapPassage("A gauge is precise")
    see("In the margin")
    see("Highlight paragraph")
    settled("wide-open")
    tap("Underline paragraph")
    see("Remove underline")
    write("A note from the keys.", in: "Write a margin note")
    see("A note from the keys.")
    settled("wide-passage")
    app.typeKey(".", modifierFlags: .command)
    XCTAssertTrue(app.navigationBars["In the margin"].waitForNonExistence(timeout: 4))
    app.typeKey("m", modifierFlags: [])
    see("In the margin")
    let count = app.staticTexts.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Note ")
    ).firstMatch
    XCTAssertTrue(count.waitForExistence(timeout: 4))
    let first = count.label
    settled("wide-note")
    let forward = app.buttons["Next note"].firstMatch.isEnabled
    app.typeKey("m", modifierFlags: forward ? [] : [.shift])
    let moved = app.staticTexts.matching(
      NSPredicate(format: "label BEGINSWITH %@ AND label != %@", "Note ", first)
    ).firstMatch
    XCTAssertTrue(moved.waitForExistence(timeout: 8), "The note stayed at \(first)")
    app.typeKey("m", modifierFlags: forward ? [.shift] : [])
    XCTAssertTrue(app.staticTexts[first].waitForExistence(timeout: 6), "Did not return to \(first)")
    app.typeKey(".", modifierFlags: .command)
    XCTAssertTrue(app.navigationBars["In the margin"].waitForNonExistence(timeout: 4))
    app.typeKey("n", modifierFlags: [])
    let pane = app.descendants(matching: .any)["notes-pane"].firstMatch
    XCTAssertTrue(pane.waitForExistence(timeout: 6), "The notes did not open beside the article")
    settled("wide-notes")
    let article = app.scrollViews.firstMatch
    XCTAssertTrue(article.isHittable, "The notes cover the article")
    XCTAssertLessThanOrEqual(article.frame.maxX, pane.frame.minX)
    app.typeKey("n", modifierFlags: [])
    XCTAssertTrue(pane.waitForNonExistence(timeout: 4))
    app.typeKey("d", modifierFlags: [])
    settled("wide-define")
    app.buttons["Done"].firstMatch.tap()
    if roomForMap {
      map.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.9)).tap()
    } else {
      app.typeKey("r", modifierFlags: [])
    }
    settled("wide-jumped")
    XCUIDevice.shared.orientation = .portrait
    settled("tall-reader")
    XCTAssertEqual(beside.exists, app.frame.width >= 800)
    write("Does a mud map help, or a sound?", in: "What stayed with you?")
    let typed = NSPredicate(format: "value CONTAINS %@", "Does a mud map help, or a sound?")
    XCTAssertTrue(
      app.descendants(matching: .any).matching(typed).firstMatch.waitForExistence(timeout: 4),
      "A shortcut took a letter while typing")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].isHittable)
    settled("typed")
    app.typeKey("2", modifierFlags: .command)
    see("Up next")
  }

  func testTheLibraryFollowsTheKeyboard() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only for iPad")
    try start()
    tab("Library")
    see("Daily round-up")
    let here = app.collectionViews.buttons.matching(NSPredicate(format: "selected == true"))
    settled("list-start")
    XCTAssertEqual(here.count, 0)
    app.typeKey("j", modifierFlags: [])
    XCTAssertTrue(here.firstMatch.waitForExistence(timeout: 4), "J shows no cursor")
    let first = here.firstMatch.label
    app.typeKey("j", modifierFlags: [])
    settled("list-cursor")
    XCTAssertEqual(here.count, 1)
    let second = here.firstMatch.label
    XCTAssertNotEqual(second, first)
    app.typeKey("k", modifierFlags: [])
    XCTAssertTrue(here.firstMatch.wait(for: \.label, toEqual: first, timeout: 4))
    app.typeKey("]", modifierFlags: [])
    settled("list-next-shelf")
    XCTAssertFalse(app.buttons[first].exists, "] stayed on the same shelf")
    app.typeKey("[", modifierFlags: [])
    XCTAssertTrue(app.buttons[first].waitForExistence(timeout: 4))
    app.typeKey("j", modifierFlags: [])
    app.typeKey("j", modifierFlags: [])
    XCTAssertTrue(here.firstMatch.wait(for: \.label, toEqual: second, timeout: 4))
    app.typeKey("\n", modifierFlags: [])
    let style = app.navigationBars.buttons["Reading style"]
    XCTAssertTrue(style.waitForExistence(timeout: 12), "Return opened nothing")
    app.typeKey("[", modifierFlags: .command)
    XCTAssertTrue(style.waitForNonExistence(timeout: 6))
    XCTAssertTrue(here.firstMatch.label.hasPrefix(second), "The list lost its place")
    app.navigationBars.buttons["Ask your library"].tap()
    let close = app.buttons["Close"].firstMatch
    XCTAssertTrue(close.waitForExistence(timeout: 6))
    app.typeKey("k", modifierFlags: [])
    close.tap()
    XCTAssertTrue(close.waitForNonExistence(timeout: 6))
    XCTAssertTrue(here.firstMatch.label.hasPrefix(second), "A key moved the list under a sheet")
    app.typeKey("/", modifierFlags: [])
    let field = app.searchFields.firstMatch
    settled("list-searching")
    app.typeText("jk gauge\n")
    XCTAssertEqual(field.value as? String, "jk gauge", "/ missed the search")
    settled("list-search")
  }

  func testAWordIsDefinedInsideTheApp() throws {
    try start()
    read()
    tapPassage("Every harbour keeps two records")
    see("In the margin")
    settled("margin-account")
    tap("Define")
    see("Which word?")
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

  func testAnArticleIsDeletedAfterAQuestion() throws {
    try start()
    read()
    option("Delete article…")
    see("This permanently deletes the article from your library.")
    settled("delete")
    app.navigationBars.buttons["Keep"].tap()
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 6))
    option("Delete article…")
    see("This permanently deletes the article from your library.")
    tap("Delete article")
    see("How much time do you have?")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForNonExistence(timeout: 6))
  }

  func testDeletingWithoutAConnectionAsksToReconnect() throws {
    try start(failing: "articles:deletionPreview")
    read()
    option("Delete article…")
    see("Reconnect to delete this article.")
    picture("delete-offline")
    XCTAssertTrue(app.buttons["Try again"].isHittable)
    XCTAssertFalse(app.collectionViews.buttons["Delete article"].exists)
  }

  func testAnArticleIsSharedWithALink() throws {
    try start()
    read()
    option("Share article…")
    see("Without your notes · link on")
    see("Share link")
    settled("share")
    tap("With your notes")
    see("Create link")
    tap("0 of")
    see("These can quote your other notes")
    settled("share-older-notes")
  }

  func testSharingWithoutAConnectionAsksToReconnect() throws {
    try start(failing: "shares:links")
    read()
    option("Share article…")
    see("Reconnect to share this.")
    XCTAssertTrue(app.buttons["Try again"].isHittable)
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
