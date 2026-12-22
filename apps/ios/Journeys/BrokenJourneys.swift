import XCTest

@MainActor final class BrokenJourneys: JourneyCase {
  func testEveryScreenOffersAWayOnWhenTheAccountCannotBeReached() throws {
    continueAfterFailure = true
    try start(broken: true)
    recovers("desk")
    tab("Library")
    recovers("library")
    tab("Notes")
    recovers("notes")
    for place in ["Reading room", "Bible", "Sources", "Settings"] {
      account(place)
      recovers(place)
      back()
    }
    account("Settings")
    let retry = app.buttons["Try again"].firstMatch
    XCTAssertTrue(retry.waitForExistence(timeout: 8))
    XCTAssertTrue(retry.isHittable)
    retry.tap()
    XCTAssertTrue(retry.waitForExistence(timeout: 8))
    XCTAssertTrue(retry.isHittable)
    for (page, place) in [
      ("Account", "Signing in"), ("AI services", "Reading services"), ("Voices", "Account voice"),
    ] {
      tap(page)
      defer { back() }
      let link = app.buttons[place]
      for _ in 0..<8 where !(link.exists && link.isHittable) { app.swipeUp(velocity: .slow) }
      guard link.exists, link.isHittable else { continue }
      link.tap()
      picture("broken-" + place)
      back()
    }
  }
}
