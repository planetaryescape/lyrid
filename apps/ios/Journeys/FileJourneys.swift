import UIKit
import XCTest

@MainActor final class FileJourneys: JourneyCase {
  private func file(_ name: String, _ data: Data) throws -> URL {
    let url = URL.temporaryDirectory.appending(path: name)
    try data.write(to: url)
    return url
  }

  private var pdf: Data {
    let page = CGRect(x: 0, y: 0, width: 612, height: 792)
    let words = [String](repeating: "The harbour keeps its own record of the tide.", count: 40)
      .joined(separator: " ")
    return UIGraphicsPDFRenderer(bounds: page).pdfData { context in
      context.beginPage()
      (words as NSString).draw(
        in: page.insetBy(dx: 60, dy: 60), withAttributes: [.font: UIFont.systemFont(ofSize: 14)])
    }
  }

  func testAPDFAsksWhereItGoesAndOpensHere() throws {
    try start(arrival: file("Harbour notes.pdf", pdf))
    XCTAssertTrue(question.waitForExistence(timeout: 12))
    settled("pdf-question")
    answer("Open on this device only")
    see("The harbour keeps its own record")
    settled("pdf-reader")
  }

  func testAPDFThatCannotBeSentOffersAWayOn() throws {
    try start(arrival: file("Harbour notes.pdf", pdf))
    answer("Add to your account")
    XCTAssertTrue(app.buttons["Try again"].firstMatch.waitForExistence(timeout: 30))
    picture("pdf-failed")
    tap("Close")
    see("How much time do you have?")
  }

  func testAnEPUBCanBeClosedBeforeItLeavesThisDevice() throws {
    try start(arrival: file("Keep this here.epub", Data("PK".utf8)))
    see("Keep this here.epub")
    XCTAssertTrue(app.buttons["Add to account"].waitForExistence(timeout: 6))
    XCTAssertFalse(app.buttons["Try again"].exists)
    picture("book-review")
    tap("Close")
    see("How much time do you have?")
  }

  func testABookThatCannotBeSentOffersAWayOn() throws {
    try start(arrival: file("Harbour book.epub", Data("PK".utf8)))
    see("Harbour book.epub")
    tap("Add to account")
    XCTAssertTrue(app.buttons["Try again"].firstMatch.waitForExistence(timeout: 30))
    picture("book-failed")
    tap("Close")
    see("How much time do you have?")
  }

  func testOfflineReadingCanBeTurnedOnAndCleared() throws {
    try start()
    account("Settings")
    let control = app.descendants(matching: .any)["Keep unread items on this device"].firstMatch
    for _ in 0..<14 where !(control.exists && control.isHittable) {
      app.swipeUp(velocity: .slow)
    }
    settled("offline")
    tap("Clear local copy")
    XCTAssertTrue(question.waitForExistence(timeout: 6))
    settled("offline-clear")
    answer("Cancel")
  }

  private func brightness(of shot: XCUIScreenshot) throws -> UInt8 {
    let image = try XCTUnwrap(shot.image.cgImage)
    let context = try XCTUnwrap(
      CGContext(
        data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 1,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    return try XCTUnwrap(context.data).load(as: UInt8.self)
  }

  private func checkPage(_ name: String, brightness range: ClosedRange<UInt8>) async throws {
    let deadline = ContinuousClock.now + .seconds(4)
    var shot = XCUIScreen.main.screenshot()
    while try !range.contains(brightness(of: shot)), ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(120))
      shot = XCUIScreen.main.screenshot()
    }
    picture(name, shot)
    let value = try brightness(of: shot)
    XCTAssertTrue(range.contains(value), "\(name) had brightness \(value)")
  }

  func testThePageFollowsTheDeviceInAutomatic() async throws {
    let device = XCUIDevice.shared
    let before = device.appearance
    defer { device.appearance = before }
    device.appearance = .dark
    try start(automatic: true)
    try await checkPage("automatic-dark", brightness: 0...100)
    device.appearance = .light
    try await checkPage("automatic-light", brightness: 175...255)
    device.appearance = .dark
    try await checkPage("automatic-dark-again", brightness: 0...100)
  }
}
