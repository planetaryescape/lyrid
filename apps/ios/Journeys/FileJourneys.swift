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

  func testABookThatCannotBeSentOffersAWayOn() throws {
    try start(arrival: file("Harbour book.epub", Data("PK".utf8)))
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

  func testThePageFollowsTheDeviceInAutomatic() throws {
    let device = XCUIDevice.shared
    let before = device.appearance
    defer { device.appearance = before }
    device.appearance = .dark
    try start(theme: "system")
    picture("automatic-dark")
    device.appearance = .light
    picture("automatic-light")
  }
}
