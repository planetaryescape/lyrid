import XCTest

@MainActor final class EdgeJourneys: JourneyCase {
  private let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  override func tearDown() async throws {
    XCUIDevice.shared.orientation = .portrait
    try await super.tearDown()
  }

  func testTheMainScreensWorkOnTheirSide() throws {
    try start()
    XCUIDevice.shared.orientation = .landscapeLeft
    settled("wide-desk")
    tab("Library")
    settled("wide-library")
    tab("Notes")
    settled("wide-ideas")
    tab("Desk")
    read()
    app.swipeUp()
    settled("wide-article")
    tap("Reading style")
    settled("wide-style")
  }

  func testAChosenWordShowsItsMeaningAndStaysInTheMargin() throws {
    try start()
    read()
    passage("Every harbour keeps two records").tap()
    tap("Define")
    see("Which word?")
    let words = app.textViews.containing(
      NSPredicate(format: "value CONTAINS %@", "Every harbour keeps")
    ).firstMatch
    let passage =
      words.exists
      ? words
      : app.textViews.matching(
        NSPredicate(format: "value CONTAINS %@", "Every harbour keeps")
      ).allElementsBoundByIndex.last ?? app.textViews.firstMatch
    passage.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 70, dy: 12))
      .press(forDuration: 1)
    let define = app.menuItems["Define"].firstMatch
    XCTAssertTrue(define.waitForExistence(timeout: 6), "The word has no Define choice")
    define.tap()
    _ = app.buttons["Another word"].waitForExistence(timeout: 15)
    settled("define-meaning")
    tap("Keep in the margin")
    settled("define-kept")
  }

  func testANoteSurvivesLeavingItsEditor() throws {
    try start(failing: "userNotes:create")
    read()
    passage("Every harbour keeps two records").tap()
    tap("Add another note")
    let editor = app.textViews["Your note"]
    XCTAssertTrue(editor.waitForExistence(timeout: 6))
    editor.typeText("The lock keeps its own time.")
    app.navigationBars["New note"].buttons["Save"].tap()
    see("Your words are still here")
    picture("note-failed")
    XCUIDevice.shared.system.open(try XCTUnwrap(URL(string: "marginalia://resume")))
    XCTAssertTrue(editor.waitForNonExistence(timeout: 10))
    _ = app.navigationBars.buttons["Article options"].waitForExistence(timeout: 12)
    picture("note-resumed")
    option("Notes")
    see("Not saved yet")
    settled("notes-unfinished")
    tap("Done")
    passage("Every harbour keeps two records").tap()
    tap("Finish your note")
    XCTAssertTrue(editor.waitForExistence(timeout: 6))
    XCTAssertEqual(editor.value as? String, "The lock keeps its own time.")
  }

  func testAQuestionWaitsForItsAnswer() throws {
    try start(failing: "companion:respond")
    read()
    passage("Every harbour keeps two records").tap()
    write("Who keeps the second one?", in: "Ask about this passage")
    tap("Ask")
    see("Who keeps the second one?")
    picture("question-failed")
    tap("Done")
    back()
    tab("Library")
    see("The harbour that learned").tap()
    see("not answered yet").tap()
    XCTAssertTrue(
      app.staticTexts["Not answered yet"].wait(for: \.isHittable, toEqual: true, timeout: 6),
      "The margin does not open at the question")
    picture("question-waiting")
    tap("Try again")
  }

  func testTheShareCardSavesAPage() throws {
    try start()
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.launch()
    safari.open(try XCTUnwrap(URL(string: "https://example.com")))
    XCTAssertTrue(safari.webViews.staticTexts.firstMatch.waitForExistence(timeout: 30))
    let share = safari.buttons["Share"].firstMatch
    if !share.waitForExistence(timeout: 4) {
      safari.buttons.matching(
        NSPredicate(format: "label CONTAINS %@ OR identifier BEGINSWITH %@", "More", "MoreMenu")
      ).firstMatch.tap()
    }
    share.tap()
    let app = safari.cells["Marginalia"].firstMatch
    XCTAssertTrue(app.waitForExistence(timeout: 15), "The share sheet has no Marginalia")
    app.tap()
    XCTAssertTrue(safari.staticTexts["Saved"].waitForExistence(timeout: 20))
    picture("share-saved")
    safari.buttons["Don’t keep this"].tap()
    XCTAssertTrue(safari.buttons["Don’t keep this"].waitForNonExistence(timeout: 8))
  }

  func testTheWidgetsAreOfferedInTheTheme() throws {
    try start()
    XCUIDevice.shared.press(.home)
    home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2)
    home.buttons["Edit"].firstMatch.tap()
    home.buttons["Add Widget"].firstMatch.tap()
    let search = home.searchFields.firstMatch
    XCTAssertTrue(search.waitForExistence(timeout: 10))
    search.tap()
    search.typeText("Marginalia")
    home.cells.matching(NSPredicate(format: "label BEGINSWITH %@", "Marginalia")).firstMatch.tap()
    XCTAssertTrue(
      home.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Add Widget")).firstMatch
        .waitForExistence(timeout: 10))
    for page in 1...3 {
      picture("widget-\(page)")
      home.swipeLeft()
    }
    XCUIDevice.shared.press(.home)
  }
}
