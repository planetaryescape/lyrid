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
    tap("This device")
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

  private func checkPicker(_ name: String) throws {
    let button = reach("Typeface")
    let shot = button.screenshot()
    picture(name, shot)
    let image = try XCTUnwrap(shot.image.cgImage)
    let width = image.width / 3
    let height = image.height / 2
    let right = image.width - min(height, image.width / 20)
    let area = CGRect(x: right - width, y: image.height / 4, width: width, height: height)
    let value = try XCTUnwrap(image.cropping(to: area))
    let gray = try XCTUnwrap(CGColorSpace(name: CGColorSpace.linearGray))
    var pixels = [UInt8](repeating: 0, count: width * height)
    try pixels.withUnsafeMutableBytes { buffer in
      let context = try XCTUnwrap(
        CGContext(
          data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
          bytesPerRow: width, space: gray, bitmapInfo: CGImageAlphaInfo.none.rawValue))
      context.draw(value, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    let dark = try Double(XCTUnwrap(pixels.min())) / 255
    let light = try Double(XCTUnwrap(pixels.max())) / 255
    XCTAssertGreaterThanOrEqual((light + 0.05) / (dark + 0.05), 4.5, name)
  }

  func testTypefaceValueFollowsThePage() async throws {
    app.terminate()
    continueAfterFailure = true
    let device = XCUIDevice.shared
    let before = device.appearance
    defer { device.appearance = before }
    device.appearance = .dark
    try start()
    account("Settings")
    tap("Reading")
    tap("Night theme")
    try await checkPage("settings-night", brightness: 0...100)
    try checkPicker("typeface-night")
    tap("Typeface")
    tap("Book")
    tap("Paper theme")
    try await checkPage("settings-paper", brightness: 175...255)
    try checkPicker("typeface-paper")
    tap("Auto theme")
    try await checkPage("settings-dark", brightness: 0...100)
    try checkPicker("typeface-dark")
    device.appearance = .light
    try await checkPage("settings-light", brightness: 175...255)
    try checkPicker("typeface-light")
    device.appearance = .dark
    try await checkPage("settings-dark-again", brightness: 0...100)
    try checkPicker("typeface-dark-again")
    let selected = reach("Typeface")
    XCTAssertTrue(selected.label.contains("Book") || selected.value as? String == "Book")
  }

  func testThePageFollowsTheDeviceInAutomatic() async throws {
    app.terminate()
    continueAfterFailure = true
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
