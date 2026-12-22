import XCTest

@MainActor final class AccountJourneys: JourneyCase {
  func testInvalidReaderAddressLeavesTheOriginalSignInAvailable() throws {
    try start(signedIn: false)
    account("Sign in")
    tap("Use your own server")
    see("Choose a server")
    let field = app.textFields["https://read.example.org"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("https://read.example.org/library")
    tap("Use this server")
    see("Enter an HTTPS address")
    tap("Cancel")
    see("reader.bhekani.com")
    see("Continue with a passkey")
  }

  func testSettingsOpenEveryAccountScreen() throws {
    try start(theme: "sepia")
    account("Settings")
    settled("settings")
    for (page, link) in [
      ("Account", "Signing in"), ("AI services", "Reading services"), ("Voices", "Account voice"),
    ] {
      tap(page)
      XCTAssertTrue(app.navigationBars[page].waitForExistence(timeout: 8))
      settled(page)
      tap(link)
      XCTAssertTrue(app.navigationBars[link].waitForExistence(timeout: 8))
      settled(link)
      back()
      back()
    }
    for page in ["Reading", "Sources", "This device", "Help and about"] {
      tap(page)
      XCTAssertTrue(app.navigationBars[page].waitForExistence(timeout: 8))
      settled("settings-" + page)
      back()
    }
  }

  func testTheOwnerReachesReadersAndSetup() throws {
    try start(theme: "ink")
    account("Settings")
    tap("Readers")
    settled("readers")
    back()
    tap("Finish owner setup")
    settled("setup")
  }

  func testTheReadingRoomShowsReportsMapAndDictionary() throws {
    try start(theme: "ink")
    account("Reading room")
    settled("room")
    fillsTheScreen("room")
    app.swipeUp()
    app.swipeUp()
    settled("room-below")
    app.navigationBars.buttons["Dictionary"].tap()
    settled("dictionary")
    tap("barge")
    settled("dictionary-word")
    app.navigationBars.buttons["Your reading"].tap()
    tap("Open the quiet display")
    settled("display")
  }

  func testBibleShelfAndSourcesOpen() throws {
    try start(theme: "paper")
    account("Bible")
    settled("bible")
    account("Sources")
    settled("sources")
    tap("Sending from other apps")
    settled("apps")
  }

  func testLibraryShelvesAndNotesOpen() throws {
    try start(theme: "sepia")
    tab("Library")
    settled("library")
    app.navigationBars.buttons["Ask your library"].tap()
    settled("ask-library")
    tap("Close")
    tab("Notes")
    settled("notes-map")
  }

  func testAnOfferOpensAndEveryReaderPanelWorks() throws {
    try start(theme: "paper")
    tap("20 minutes")
    settled("offer")
    tap("Read")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 12))
    settled("article")
    fillsTheScreen("article")
    app.navigationBars.buttons["Reading style"].tap()
    settled("style")
    tap("Done")
    for item in ["Ask the article", "Notes"] {
      option(item)
      settled("panel " + item)
      if item == "Notes" { closeNotes() } else { tap("Done") }
    }
    option("Open original", tapping: false)
    leave()
    if mode["JOURNEY_TEXT"] == nil {
      option("Go to")
      picture("places")
      leave()
    }
    option("Rate this article")
    settled("reflection")
  }

  private func leave() {
    if app.buttons["Close"].exists {
      tap("Close")
    } else {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.95)).tap()
      _ = app.collectionViews.buttons["Map and search"].waitForNonExistence(timeout: 4)
    }
  }
}
