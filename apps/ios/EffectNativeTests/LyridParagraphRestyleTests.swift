import Foundation
import LyridEffect
import UIKit
import XCTest

@MainActor
final class LyridParagraphRestyleTests: XCTestCase {
  private let storyId = "9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D"
  private let text = "Boil the clear 👋 water and wait."
  private let selection = NSRange(location: 9, length: 14)

  private var initialProps: [String: Any] {
    [
      "storyId": storyId,
      "textVersion": 7,
      "paragraphIndex": 0,
      "text": text,
    ]
  }

  override func setUp() {
    super.setUp()
    EffectParagraphTextPool.shared.drain()
  }

  override func tearDown() {
    EffectParagraphTextPool.shared.drain()
    super.tearDown()
  }

  func testAppearancePropsPreserveAstralSelectionAndDeduplicateCallbacks() throws {
    var events: [(String, [String: Any])] = []
    let view = LyridParagraphView(
      emit: { name, payload in events.append((name, payload)) },
      invalidateSize: {}
    )
    view.traitOverrides.preferredContentSizeCategory = .large
    view.traitOverrides.legibilityWeight = .regular
    view.updateTraitsIfNeeded()
    view.update(initialProps)
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    view.frame = CGRect(x: 0, y: 0, width: 320, height: 100)
    window.addSubview(view)
    defer { view.removeFromSuperview() }
    view.layoutIfNeeded()
    let textView = try XCTUnwrap(view.activeTextView)
    textView.selectedRange = selection
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 1)
    XCTAssertEqual(events.last?.0, "selectionChanged")
    XCTAssertEqual(events.last?.1["version"] as? Int, 1)
    XCTAssertEqual(events.last?.1["storyId"] as? String, storyId)
    XCTAssertEqual(events.last?.1["textVersion"] as? Int, 7)
    XCTAssertEqual(events.last?.1["paragraphIndex"] as? Int, 0)
    XCTAssertEqual(events.last?.1["start"] as? Int, 9)
    XCTAssertEqual(events.last?.1["length"] as? Int, 14)

    let updates: [[String: Any]] = [
      ["theme": "night"],
      ["typeface": "sans"],
      ["fontSize": 26],
      ["lineSpacing": 0.5],
      ["justified": true],
      ["indented": true],
      initialProps.merging(["fontSize": 28]) { _, next in next },
    ]
    for update in updates {
      view.update(update)
      XCTAssertTrue(view.activeTextView === textView)
      XCTAssertEqual(textView.selectedRange, selection)
      view.textViewDidChangeSelection(textView)
      view.textViewDidChangeSelection(textView)
      XCTAssertEqual(events.count, 1)
    }

    let font = try XCTUnwrap(
      textView.attributedText.attribute(.font, at: 0, effectiveRange: nil) as? UIFont
    )
    XCTAssertEqual(font.pointSize, 28, accuracy: 0.01)
    XCTAssertEqual(font.fontName, UIFont.systemFont(ofSize: 28).fontName)
    let paragraph = try XCTUnwrap(
      textView.attributedText.attribute(.paragraphStyle, at: 0, effectiveRange: nil)
        as? NSParagraphStyle
    )
    XCTAssertEqual(paragraph.lineSpacing, 14, accuracy: 0.01)
    XCTAssertEqual(paragraph.alignment, .justified)
    XCTAssertEqual(paragraph.firstLineHeadIndent, 44.8, accuracy: 0.01)

    textView.selectedRange = NSRange(location: 15, length: 2)
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 2)
    XCTAssertEqual(events.last?.1["start"] as? Int, 15)
    XCTAssertEqual(events.last?.1["length"] as? Int, 2)
    view.command("clearSelection", [])
    view.textViewDidChangeSelection(textView)
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 3)
    XCTAssertEqual(events.last?.1["length"] as? Int, 0)
  }

  func testIdentityAndContentUpdatesStillClearSelectionWithoutSyntheticEvents() throws {
    let updates: [[String: Any]] = [
      ["storyId": "18700000-0000-4000-8000-000000000001"],
      ["textVersion": 8],
      ["paragraphIndex": 1],
      ["text": "Boil the clear 👋 water and wait!"],
      ["block": ["kind": "quote"]],
      ["spans": [["start": 9, "length": 14, "bold": true]]],
      ["marks": [["start": 9, "length": 14, "kind": "highlight", "color": "green"]]],
      ["wash": true],
    ]
    for update in updates {
      for withRestyle in [false, true] {
        var events: [(String, [String: Any])] = []
        let view = LyridParagraphView(
          emit: { name, payload in events.append((name, payload)) },
          invalidateSize: {}
        )
        view.update(initialProps)
        let textView = try XCTUnwrap(view.activeTextView)
        textView.selectedRange = selection
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 1)
        var changed = update
        if withRestyle { changed["theme"] = "night" }
        view.update(changed)
        XCTAssertEqual(textView.selectedRange.length, 0)
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 1)

        textView.selectedRange = selection
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(events.last?.1["storyId"] as? String, update["storyId"] as? String ?? storyId)
        XCTAssertEqual(events.last?.1["textVersion"] as? Int, update["textVersion"] as? Int ?? 7)
        XCTAssertEqual(events.last?.1["paragraphIndex"] as? Int, update["paragraphIndex"] as? Int ?? 0)
        XCTAssertEqual(events.last?.1["start"] as? Int, 9)
        XCTAssertEqual(events.last?.1["length"] as? Int, 14)
      }
    }
  }

  func testCanonicallyEqualTextChangesUseExactUTF16AndClearSelection() throws {
    let composed = "caf\u{00e9} 👋 note"
    let decomposed = "cafe\u{0301} 👋 note"
    XCTAssertEqual(composed, decomposed)
    XCTAssertNotEqual(Array(composed.utf16), Array(decomposed.utf16))
    for (before, after) in [(composed, decomposed), (decomposed, composed)] {
      for withRestyle in [false, true] {
        var events: [(String, [String: Any])] = []
        let view = LyridParagraphView(
          emit: { name, payload in events.append((name, payload)) },
          invalidateSize: {}
        )
        view.update(initialProps.merging(["text": before]) { _, next in next })
        let textView = try XCTUnwrap(view.activeTextView)
        textView.selectedRange = (before as NSString).range(of: "👋")
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 1)
        var update: [String: Any] = ["text": after]
        if withRestyle { update["fontSize"] = 26 }
        view.update(update)
        XCTAssertEqual(textView.selectedRange.length, 0)
        XCTAssertEqual(Array(textView.attributedText.string.utf16), Array(after.utf16))
        XCTAssertEqual(textView.attributedText.length, after.utf16.count)
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 1)
        let nextSelection = (after as NSString).range(of: "👋")
        textView.selectedRange = nextSelection
        view.textViewDidChangeSelection(textView)
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(events.last?.1["start"] as? Int, nextSelection.location)
        XCTAssertEqual(events.last?.1["length"] as? Int, 2)
      }
    }
  }

  func testCanonicalContentAttributeChangesAreNotAppearanceOnly() throws {
    let before = "caf\u{00e9}"
    let after = "cafe\u{0301}"
    let contentPairs: [([String: Any], [String: Any])] = [
      (
        ["block": ["kind": "item", "marker": before, "depth": 0]],
        ["block": ["kind": "item", "marker": after, "depth": 0]]
      ),
      (
        ["spans": [["start": 0, "length": 4, "link": "https://example.com/\(before)"]]],
        ["spans": [["start": 0, "length": 4, "link": "https://example.com/\(after)"]]]
      ),
      (
        ["marks": [["start": 0, "length": 4, "kind": "highlight", "color": before]]],
        ["marks": [["start": 0, "length": 4, "kind": "highlight", "color": after]]]
      ),
    ]
    for (oldContent, nextContent) in contentPairs {
      let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
      view.update(initialProps.merging(oldContent) { _, next in next })
      let textView = try XCTUnwrap(view.activeTextView)
      textView.selectedRange = selection
      view.textViewDidChangeSelection(textView)
      view.update(nextContent.merging(["theme": "night"]) { _, next in next })
      XCTAssertEqual(textView.selectedRange.length, 0)
    }
  }

  func testDisablingAndRecyclingNeverRestoreSelectionDuringRestyling() throws {
    var events: [(String, [String: Any])] = []
    let view = LyridParagraphView(
      emit: { name, payload in events.append((name, payload)) },
      invalidateSize: {}
    )
    view.update(initialProps)
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    window.addSubview(view)
    defer { view.removeFromSuperview() }
    let textView = try XCTUnwrap(view.activeTextView)
    textView.selectedRange = selection
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 1)

    view.update(["selectable": false, "fontSize": 26])
    XCTAssertFalse(textView.isSelectable)
    XCTAssertEqual(textView.selectedRange.length, 0)
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 1)
    view.update(["selectable": true, "theme": "night"])
    XCTAssertTrue(textView.isSelectable)
    XCTAssertEqual(textView.selectedRange.length, 0)
    textView.selectedRange = selection
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, 2)

    view.removeFromSuperview()
    XCTAssertNil(view.activeTextView)
    XCTAssertEqual(textView.selectedRange.length, 0)
    window.addSubview(view)
    let recycled = try XCTUnwrap(view.activeTextView)
    XCTAssertEqual(recycled.selectedRange.length, 0)
    view.update(["lineSpacing": 0.5])
    XCTAssertEqual(recycled.selectedRange.length, 0)
    view.textViewDidChangeSelection(recycled)
    XCTAssertEqual(events.count, 2)
    recycled.selectedRange = selection
    view.textViewDidChangeSelection(recycled)
    XCTAssertEqual(events.count, 3)

    view.removeFromSuperview()
    XCTAssertNil(view.activeTextView)
    view.update(["justified": true])
    let detached = try XCTUnwrap(view.activeTextView)
    XCTAssertEqual(detached.selectedRange.length, 0)
    view.textViewDidChangeSelection(detached)
    XCTAssertEqual(events.count, 3)
  }
}
