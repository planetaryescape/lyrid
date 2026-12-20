import XCTest

@MainActor final class DeeperJourneys: JourneyCase {
  func testEverySignInStepOpensAndReturns() throws {
    try start(signedIn: false)
    account("Sign in")
    for (step, name) in [
      ("Use email and password", "sign-in-email"), ("I have an invite", "sign-in-invite"),
      ("Request access", "sign-in-request"),
    ] {
      tap(step)
      settled(name)
      app.swipeDown()
      tap(step == "Use email and password" ? "Use a passkey" : "Back to sign in")
      see("Continue with a passkey")
    }
  }

  func testSigningInCanBeChangedSafely() throws {
    try start()
    account("Settings")
    tap("Signing in")
    tap("Remove iPhone passkey")
    alert("passkey-remove")
    tap("Authenticator codes")
    settled("authenticator")
    back()
    tap("Change password")
    settled("password")
  }

  func testSettingsShowModelsBibleAndFeedback() throws {
    try start()
    account("Settings")
    for (name, label) in [
      ("settings-models", "Annotations"), ("settings-bible", "Look in"),
      ("settings-account", "Reading services"), ("settings-end", "Test feedback"),
    ] {
      _ = reach(label)
      settled(name)
    }
    let leaving = app.buttons["Sign out"].firstMatch
    for _ in 0..<8 where !(leaving.exists && leaving.frame.minY > 160) {
      app.swipeDown(velocity: .slow)
    }
    leaving.tap()
    see("locked, until you sign in again")
    settled("settings-sign-out")
    answer("Cancel")
  }

  func testAFeedCanBeLeftWithoutLosingArticles() throws {
    try start()
    account("Sources")
    tap("Manage Tide Words")
    picture("feed-menu")
    tap("Unsubscribe")
    settled("feed-leave")
    app.navigationBars.buttons["Cancel"].tap()
    tap("Sending from other apps")
    write("Mail on my laptop", in: "App name, for example mail on my laptop")
    tap("Create token")
    settled("app-token")
    tap("Revoke")
    alert("app-revoke")
  }

  func testTheOwnerDecidesARequest() throws {
    try start()
    account("Settings")
    tap("Readers")
    tap("Decline Sample Reader Three")
    alert("reader-decline")
    tap("Approve Sample Reader Three")
    settled("reader-link")
    tap("Disable")
    alert("reader-disable")
  }

  func testTheShelvesCanBeSearchedAndManaged() throws {
    try start()
    tab("Library")
    tap("Options for Daily round-up 8")
    settled("shelf-options")
    tap("Close")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Shelf")).firstMatch.tap()
    picture("shelf-menu")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Loved")).firstMatch.tap()
    settled("shelf-loved")
    write("gauge\n", in: "Title, text or topic")
    settled("shelf-search")
  }

  func testTheLibraryAnswersAndShowsItsSources() throws {
    try start()
    tab("Library")
    app.navigationBars.buttons["Ask your library"].tap()
    tap("What did I love recently?")
    see("Two of your articles agree")
    settled("library-answer")
    tap("Report an answer")
    see("Email support")
    see("Copy email address")
    picture("report-answer")
  }

  func testGoalsTopicsAndNotesCanBeChanged() throws {
    try start()
    account("Reading room")
    tap("Edit daily goal")
    settled("goal")
    app.navigationBars.buttons["Cancel"].tap()
    tap("Review suggestion")
    XCTAssertTrue(question.waitForExistence(timeout: 6))
    settled("topics-merge")
    answer("Decide later")
  }

  func testTheMapLinksAndWritesIdeas() throws {
    try start()
    tab("Notes")
    settled("ideas")
    tap("Reply")
    settled("idea-reply")
    app.navigationBars.buttons["Close"].tap()
  }

  func testAWordGetsItsMeaningAndAParagraphItsNotes() throws {
    try start()
    read()
    passage("Every harbour keeps two records").tap()
    write("Both records count.", in: "Write a margin note")
    settled("margin-typed")
    tap("Explain")
    see("The table was printed for the quay")
    settled("margin-answer")
    app.navigationBars.buttons["Done"].tap()
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 12))
    let note = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", "Both records count.")
    ).firstMatch
    for _ in 0..<4 where !note.exists { app.swipeUp(velocity: .slow) }
    see("Both records count.")
    settled("article-noted")
    passage("The ridge road kept the same kind").tap()
    see("In the margin")
    settled("annotation")
    tap("Keep in your notes")
    see("Kept in your notes")
    picture("annotation-kept")
    tap("Report an answer")
    see("Email support")
    see("Copy email address")
    settled("annotation-report")
  }

  func testPassagesEditionsAndStudiesOpen() throws {
    try start(scene: "bible")
    read()
    tap("John 1:1")
    settled("place-picker")
    tap("Close")
    tap("World English Bible")
    picture("edition-menu")
    app.buttons["Change edition"].tap()
    settled("edition-picker")
    tap("Close")
    tap("World English Bible")
    app.buttons["Compare editions"].tap()
    settled("compare-picker")
    tap("Berean Standard Bible")
    see("A note from the comparison edition.")
    settled("comparing")
    tap("Study this passage")
    tap("John 1:1–2")
    settled("study-result")
    app.swipeUp()
    app.swipeUp()
    settled("study-below")
    app.links["[1]"].firstMatch.tap()
    settled("study-source")
    tap("Done")
    leave("John 1:1–2")
    tap("How Deep study works")
    settled("study-help")
    leave("How Deep study works")
    tap("Done")
    tap("Word study")
    tap("Load original words")
    settled("words-original")
  }

  func testListeningInTheAccountVoiceHasItsControls() throws {
    try start()
    read()
    option("Listen from here")
    answer("Account voice")
    _ = app.buttons["Next paragraph"].waitForExistence(timeout: 12)
    settled("account-player")
  }

  private func leave(_ title: String) {
    app.navigationBars[title].buttons.firstMatch.tap()
    XCTAssertTrue(app.navigationBars["Deep study"].waitForExistence(timeout: 6))
  }

  private func alert(_ name: String) {
    XCTAssertTrue(question.waitForExistence(timeout: 6), "\(name) didn’t ask")
    settled(name)
    answer("Cancel")
  }
}
