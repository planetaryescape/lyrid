import XCTest

final class RuntimeJourneys: XCTestCase {
  @MainActor
  func testNativeControlNavigationAndForegroundRestore() {
    let app = XCUIApplication()
    app.launchEnvironment["LYRID_EFFECT_TELEMETRY"] = "1"
    app.launch()
    XCTAssertTrue(app.buttons["Check runtime"].waitForExistence(timeout: 30))
    app.buttons["Check runtime"].tap()
    XCTAssertTrue(app.staticTexts["Checks: 1"].waitForExistence(timeout: 5))
    app.buttons["Build information"].tap()
    XCTAssertTrue(app.staticTexts["Effect UI · Fabric · Hermes"].waitForExistence(timeout: 5))
    app.buttons["Back"].tap()
    XCTAssertTrue(app.staticTexts["Checks: 1"].waitForExistence(timeout: 5))
    XCUIDevice.shared.press(.home)
    app.activate()
    XCTAssertTrue(app.staticTexts["App state: active"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Checks: 1"].exists)
  }
}
