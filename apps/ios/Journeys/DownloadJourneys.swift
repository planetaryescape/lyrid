import XCTest

@MainActor final class DownloadJourneys: JourneyCase {
  private func paste() {
    see("Open a PDF")
    see("Sign in to sync your library")
    tap("Add an article")
    app.segmentedControls.buttons["Text"].tap()
    app.textFields["Title"].tap()
    app.textFields["Title"].typeText("Tea")
    app.textViews["Article text"].tap()
    app.textViews["Article text"].typeText(
      "Tea grows on hills where the mist stays late.\n\nWater comes next, and it must be fresh.\n\nPour it slowly and wait four minutes."
    )
    settled("import")
    tap("Save")
  }

  func testPastedTextCanBeReadAnnotatedAndHeard() throws {
    try start(signedIn: false)
    settled("desk-empty")
    paste()
    settled("desk-one")
    account("Downloads")
    settled("downloads")
    see("Tea").tap()
    settled("reader")
    see("Water comes next").tap()
    settled("margin")
    write("Filter it first.", in: "Write a margin note")
    app.navigationBars.buttons["Done"].tap()
    see("Filter it first.")
    settled("reader-note")
    tap("Listen")
    settled("player")
  }

  func testASignedOutReaderCanLeaveEveryScreen() throws {
    try start(signedIn: false)
    tab("Library")
    settled("library-empty")
    tab("Notes")
    settled("notes-empty")
    account("Settings")
    settled("settings-out")
    tap("Help and about")
    settled("settings-out-about")
    tap("Privacy policy")
    see("What we store and why", 20)
    settled("privacy")
    back()
    back()
    back()
    account("Device dictionary")
    settled("dictionary-out")
    back()
    account("Sign in")
    settled("sign-in")
    app.navigationBars.buttons["Close"].tap()
    see("How much time do you have?")
  }
}
