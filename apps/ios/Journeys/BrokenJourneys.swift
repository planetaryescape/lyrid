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
    for place in ["Signing in", "Reading services", "Account voice"] {
      let link = app.buttons[place]
      for _ in 0..<8 where !(link.exists && link.isHittable) { app.swipeUp(velocity: .slow) }
      guard link.exists, link.isHittable else { continue }
      link.tap()
      picture("broken-" + place)
      back()
    }
  }
}
