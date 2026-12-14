import SwiftUI
import XCTest

@testable import Marginalia

@MainActor final class ShareCardTests: XCTestCase {
  private var window: UIWindow?

  override func tearDown() async throws { window?.isHidden = true }

  private func card(_ size: DynamicTypeSize) throws -> UIScrollView? {
    let save = ShareSave()
    save.title = "A long title about the many ways a patient reader returns to the margin"
    save.source = "journal.example.com"
    save.read = {}
    save.undo = {}
    save.stage = .saved("Downloads when you open Marginalia")
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
    window.rootViewController = UIHostingController(
      rootView: ShareCard(save: save).environment(\.dynamicTypeSize, size))
    window.isHidden = false
    window.layoutIfNeeded()
    self.window = window
    func find(_ view: UIView) -> UIScrollView? {
      view as? UIScrollView ?? view.subviews.lazy.compactMap(find).first
    }
    return find(window)
  }

  func testLargeTextCanScrollToTheButtons() throws {
    let scroll = try XCTUnwrap(card(.accessibility5))
    XCTAssertGreaterThan(scroll.contentSize.height, scroll.bounds.height)
  }

  func testOrdinaryTextFillsTheCardWithoutScrolling() throws {
    let scroll = try XCTUnwrap(card(.large))
    let room =
      scroll.bounds.height - scroll.adjustedContentInset.top - scroll.adjustedContentInset.bottom
    XCTAssertEqual(scroll.contentSize.height, room, accuracy: 1)
  }

  func testAFailedUndoSaysTheArticleIsStillSaved() {
    let save = ShareSave()
    var closed = 0
    save.close = { closed += 1 }
    save.stage = .saved("Ready to read offline")
    save.forget { throw ReaderError.unavailable }
    XCTAssertEqual(save.heading, "Still saved")
    XCTAssertTrue(save.detail.contains("Try again"))
    XCTAssertTrue(save.finished)
    XCTAssertEqual(closed, 0)
    save.forget {}
    XCTAssertEqual(closed, 1)
  }
}
