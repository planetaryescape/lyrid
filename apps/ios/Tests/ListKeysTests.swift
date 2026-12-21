import SwiftUI
import UIKit
import XCTest

@testable import Marginalia

@MainActor final class ListKeysTests: XCTestCase {
  func testTheCursorStepsAndStopsAtTheEnds() {
    let ids = ["a", "b", "c"]
    XCTAssertEqual(ListStop.step(ids, from: nil, by: 1), "a")
    XCTAssertEqual(ListStop.step(ids, from: nil, by: -1), "a")
    XCTAssertEqual(ListStop.step(ids, from: "a", by: 1), "b")
    XCTAssertEqual(ListStop.step(ids, from: "a", by: -1), "a")
    XCTAssertEqual(ListStop.step(ids, from: "c", by: 1), "c")
    XCTAssertEqual(ListStop.step(ids, from: "gone", by: 1), "a")
    XCTAssertNil(ListStop.step([], from: "a", by: 1))
  }

  func testShelvesTurnRoundAtBothEnds() throws {
    let first = try XCTUnwrap(AccountShelf.allCases.first)
    let last = try XCTUnwrap(AccountShelf.allCases.last)
    XCTAssertEqual(first.turned(-1), last)
    XCTAssertEqual(last.turned(1), first)
  }

  func testSingleKeyResolutionKeepsParentShortcutsAlongsideDockedScopes() {
    var ran = [String]()
    let reader = [
      KeyAction("Notes", "n") { ran.append("reader-n") },
      KeyAction("Next", "m") { ran.append("reader-m") },
      KeyAction("Previous", "m", .shift) { ran.append("reader-M") },
      KeyAction("Close", "[", .command) { ran.append("reader-cmd-[") },
    ]
    let notes = KeyAction.close { ran.append("notes-close") }
    let resolved = KeyBoard.resolvedSingleKeys(from: [reader, notes], single: true, typing: false)
    XCTAssertEqual(resolved.map(\.id), ["n-0", "m-0", "m-\(EventModifiers.shift.rawValue)"])
    for action in resolved { action.run() }
    XCTAssertEqual(ran, ["reader-n", "reader-m", "reader-M"])
  }

  func testSingleKeysPauseWhileTypingOrDisabled() {
    let actions = [
      KeyAction("Notes", "n") {},
      KeyAction("Previous", "m", .shift) {},
      KeyAction("Open", .return) {},
      KeyAction("Back", .delete) {},
      KeyAction("Close", .escape) {},
      KeyAction("Library", "2", .command) {},
    ]
    XCTAssertTrue(KeyBoard.resolvedSingleKeys(from: [actions], single: true, typing: true).isEmpty)
    XCTAssertTrue(
      KeyBoard.resolvedSingleKeys(from: [actions], single: false, typing: false).isEmpty)
    let active = KeyBoard.resolvedSingleKeys(from: [actions], single: true, typing: false)
    XCTAssertEqual(active.map(\.uiInput), ["n", "m", "\r", UIKeyCommand.inputDelete])
    XCTAssertEqual(active.map(\.uiModifiers), [[], .shift, [], []])
  }

  func testLaterScopeOverridesCollidingSingleKey() {
    var winner = ""
    let outer = [KeyAction("Outer", "n") { winner = "outer" }]
    let inner = [KeyAction("Inner", "n") { winner = "inner" }]
    let resolved = KeyBoard.resolvedSingleKeys(from: [outer, inner], single: true, typing: false)
    XCTAssertEqual(resolved.count, 1)
    resolved[0].run()
    XCTAssertEqual(winner, "inner")
  }

  func testEditableTextDetectionIgnoresReadOnlyAndHiddenViews() {
    let field = UITextField()
    XCTAssertTrue(KeyBoard.isEditable(field))
    let hiddenField = UITextField()
    hiddenField.alpha = 0
    XCTAssertFalse(KeyBoard.isEditable(hiddenField))
    let editableText = UITextView()
    editableText.isEditable = true
    XCTAssertTrue(KeyBoard.isEditable(editableText))
    let readOnlyText = UITextView()
    readOnlyText.isEditable = false
    XCTAssertFalse(KeyBoard.isEditable(readOnlyText))
    XCTAssertFalse(KeyBoard.keepsFirstResponder(readOnlyText))
    readOnlyText.text = "He caught a bass."
    readOnlyText.selectedRange = NSRange(location: 12, length: 4)
    XCTAssertFalse(KeyBoard.isEditable(readOnlyText))
    XCTAssertTrue(KeyBoard.keepsFirstResponder(readOnlyText))
    readOnlyText.isHidden = true
    XCTAssertFalse(KeyBoard.keepsFirstResponder(readOnlyText))
  }
}
