import EffectUINative
import Foundation
import LyridEffect
import UIKit
import XCTest

@MainActor
final class LyridParagraphViewTests: XCTestCase {
  private let richStoryId = "9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D"
  private let emojiParagraph = "Boil the clear 👋 water and wait."
  private let clefParagraph = "𝄞 Tea tea tea"
  private let combiningParagraph = "caf\u{0065}\u{0301} 日本 isn\u{2019}t"

  override func setUp() {
    super.setUp()
    EffectParagraphTextPool.shared.drain()
  }

  override func tearDown() {
    EffectParagraphTextPool.shared.drain()
    super.tearDown()
  }

  func testEffectViewRegistryIsIdempotentAndInstantiatesHostedSlot() throws {
    EffectViewRegistry.registerIfNeeded()
    EffectViewRegistry.registerIfNeeded()

    XCTAssertNotNil(
      NSClassFromString("EffectUIHost_\(LyridParagraphView.viewName)"),
      "EffectUI.register must install Fabric host subclass for LyridParagraphView"
    )

    var emitted: [(String, [String: Any])] = []
    var invalidations = 0
    let slot = _EffectUIHostSlot(
      name: LyridParagraphView.viewName,
      emit: { name, payload in emitted.append((name, payload)) },
      invalidateSize: { invalidations += 1 }
    )
    let paragraphView = try XCTUnwrap(slot.view as? LyridParagraphView)
    slot.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": emojiParagraph,
    ])
    XCTAssertEqual(paragraphView.activeTextView?.attributedText.string, emojiParagraph)
    XCTAssertGreaterThan(paragraphView.intrinsicContentSize.height, 0)
    XCTAssertEqual(paragraphView.intrinsicContentSize.width, UIView.noIntrinsicMetric)
    XCTAssertTrue(emitted.isEmpty)
    XCTAssertEqual(invalidations, 0)
  }

  func testUsesTextKit1AndReflowsAcrossIPhoneIPadAndDynamicTypeWidths() throws {
    var invalidations = 0
    let view = LyridParagraphView(
      emit: { _, _ in },
      invalidateSize: { invalidations += 1 }
    )
    let longParagraph =
      "A clear morning across the harbour lets the ferry line up with the stone pier while readers check the tide table beside the rail and keep short notes in the margin."

    view.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": longParagraph,
      "block": ["kind": "body"],
      "fontSize": 18,
    ])

    let textView = try XCTUnwrap(view.activeTextView)
    XCTAssertNil(textView.textLayoutManager, "Paragraph view must use TextKit 1")
    XCTAssertFalse(textView.isEditable)
    XCTAssertFalse(textView.isScrollEnabled)
    XCTAssertEqual(textView.textContainerInset, .zero)
    XCTAssertEqual(textView.textContainer.lineFragmentPadding, 0)

    view.frame = CGRect(x: 0, y: 0, width: 320, height: 10)
    view.layoutSubviews()
    let iphoneHeight = view.intrinsicContentSize.height
    XCTAssertEqual(view.intrinsicContentSize.width, UIView.noIntrinsicMetric)
    XCTAssertGreaterThan(iphoneHeight, 60)
    let countAfterPhoneLayout = invalidations
    XCTAssertEqual(countAfterPhoneLayout, 1)

    // Re-laying out at the same width with the updated height must not loop invalidations.
    view.frame = CGRect(x: 0, y: 0, width: 320, height: iphoneHeight)
    view.layoutSubviews()
    XCTAssertEqual(invalidations, countAfterPhoneLayout)

    // Widening to iPad width reduces wrapped height and notifies Fabric once.
    view.frame = CGRect(x: 0, y: 0, width: 680, height: iphoneHeight)
    view.layoutSubviews()
    let ipadHeight = view.intrinsicContentSize.height
    XCTAssertGreaterThan(ipadHeight, 0)
    XCTAssertLessThan(ipadHeight, iphoneHeight)
    XCTAssertEqual(invalidations, countAfterPhoneLayout + 1)

    let countAfterPadLayout = invalidations
    view.frame = CGRect(x: 0, y: 0, width: 680, height: ipadHeight)
    view.layoutSubviews()
    XCTAssertEqual(invalidations, countAfterPadLayout)

    // Dynamic Type scaling increases height and invalidates size cleanly.
    view.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
    view.updateTraitsIfNeeded()
    let largeTypeHeight = view.intrinsicContentSize.height
    XCTAssertGreaterThan(largeTypeHeight, ipadHeight)
    XCTAssertEqual(invalidations, countAfterPadLayout + 1)
  }

  func testAppliesAstralUtf16SpansAndMarksMatchingSwiftStoryFixture() throws {
    let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
    view.update([
      "storyId": richStoryId,
      "textVersion": 2,
      "paragraphIndex": 0,
      "text": emojiParagraph,
      "block": ["kind": "heading", "level": 2],
      "spans": [
        [
          "start": 9,
          "length": 14,
          "bold": true,
          "italic": false,
          "code": false,
          "struck": false,
          "raised": false,
          "lowered": false,
        ],
        [
          "start": 28,
          "length": 4,
          "bold": false,
          "italic": true,
          "code": true,
          "struck": true,
          "raised": true,
          "lowered": true,
          "link": "https://example.com/wait",
        ],
      ],
      "marks": [
        [
          "start": 9,
          "length": 14,
          "kind": "highlight",
          "color": "green",
        ]
      ],
      "wash": false,
    ])

    let textView = try XCTUnwrap(view.activeTextView)
    let attributed = try XCTUnwrap(textView.attributedText)
    XCTAssertEqual(attributed.string, emojiParagraph)

    let wholeEmoji = NSRange(location: 0, length: attributed.length)
    var highlightRange = NSRange(location: 0, length: 0)
    let bg = attributed.attribute(
      .backgroundColor,
      at: 15,
      longestEffectiveRange: &highlightRange,
      in: wholeEmoji
    )
    XCTAssertNotNil(bg)
    XCTAssertEqual(highlightRange, NSRange(location: 9, length: 14))

    var linkRange = NSRange(location: 0, length: 0)
    let link =
      attributed.attribute(
        .link,
        at: 28,
        longestEffectiveRange: &linkRange,
        in: wholeEmoji
      ) as? URL
    XCTAssertEqual(link?.absoluteString, "https://example.com/wait")
    XCTAssertEqual(linkRange, NSRange(location: 28, length: 4))

    let strike = attributed.attribute(.strikethroughStyle, at: 28, effectiveRange: nil) as? Int
    XCTAssertEqual(strike, NSUnderlineStyle.single.rawValue)

    // Paragraph 1: astral clef UTF-16 highlight + graphite underline.
    view.update([
      "paragraphIndex": 1,
      "text": clefParagraph,
      "block": ["kind": "item", "marker": "3.", "depth": 1],
      "spans": [],
      "marks": [
        ["start": 0, "length": 6, "kind": "highlight", "color": "green"],
        ["start": 11, "length": 3, "kind": "underline", "color": "graphite"],
      ],
    ])
    let clefText = try XCTUnwrap(textView.attributedText)
    XCTAssertEqual(clefText.string, clefParagraph)
    let wholeClef = NSRange(location: 0, length: clefText.length)
    var clefRange = NSRange(location: 0, length: 0)
    XCTAssertNotNil(
      clefText.attribute(
        .backgroundColor,
        at: 0,
        longestEffectiveRange: &clefRange,
        in: wholeClef
      )
    )
    XCTAssertEqual(clefRange, NSRange(location: 0, length: 6))

    var teaRange = NSRange(location: 0, length: 0)
    let teaUnderline =
      clefText.attribute(
        .underlineStyle,
        at: 11,
        longestEffectiveRange: &teaRange,
        in: wholeClef
      ) as? Int
    XCTAssertEqual(teaUnderline, NSUnderlineStyle.single.rawValue)
    XCTAssertEqual(teaRange, NSRange(location: 11, length: 3))

    // Paragraph 3: combining accent + CJK + curly apostrophe.
    view.update([
      "paragraphIndex": 3,
      "text": combiningParagraph,
      "block": ["kind": "body"],
      "spans": [],
      "marks": [],
    ])
    XCTAssertEqual(textView.attributedText.string, combiningParagraph)
    XCTAssertGreaterThan(view.intrinsicContentSize.height, 0)
  }

  func testSkipsMalformedOutOfBoundsSurrogateSplittingSpansAndUnsafeLinks() throws {
    let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
    view.update([
      "storyId": richStoryId,
      "textVersion": pow(2.0, 63.0),
      "paragraphIndex": -pow(2.0, 64.0),
      "text": emojiParagraph,
      "block": ["kind": "body", "level": pow(2.0, 63.0)],
      "spans": [
        ["start": -1, "length": 2, "bold": true],
        ["start": 15, "length": 1, "bold": true],
        ["start": 16, "length": 2, "bold": true],
        ["start": 30, "length": 10, "bold": true],
        ["start": pow(2.0, 63.0), "length": 2, "bold": true],
        ["start": 0, "length": 4, "link": "javascript:alert(1)"],
        ["start": 5, "length": 3, "link": "file:///etc/passwd"],
        ["start": 9, "length": 5, "link": "http:example.com"],
        ["start": 28, "length": 4, "link": "mailto:reader@example.com"],
      ],
      "marks": [
        ["start": 15, "length": 1, "kind": "highlight", "color": "yellow"],
        ["start": 0, "length": 999, "kind": "underline", "color": "cobalt"],
        ["start": 0, "length": pow(2.0, 63.0), "kind": "underline", "color": "cobalt"],
      ],
    ])

    let attributed = try XCTUnwrap(view.activeTextView?.attributedText)
    XCTAssertNil(attributed.attribute(.link, at: 0, effectiveRange: nil))
    XCTAssertNil(attributed.attribute(.link, at: 5, effectiveRange: nil))
    XCTAssertNil(attributed.attribute(.link, at: 9, effectiveRange: nil))
    let safeLink = attributed.attribute(.link, at: 28, effectiveRange: nil) as? URL
    XCTAssertEqual(safeLink?.absoluteString, "mailto:reader@example.com")
    XCTAssertNil(attributed.attribute(.backgroundColor, at: 15, effectiveRange: nil))
    XCTAssertNil(attributed.attribute(.underlineStyle, at: 0, effectiveRange: nil))
    for offset in [0, 15, 16, 17, 30] {
      let font = try XCTUnwrap(attributed.attribute(.font, at: offset, effectiveRange: nil) as? UIFont)
      XCTAssertFalse(
        font.fontDescriptor.symbolicTraits.contains(.traitBold),
        "Malformed bold span must not apply at UTF-16 offset \(offset)"
      )
    }
  }

  func testSelectionAccessibilityAndVersionedEvents() throws {
    var events: [(String, [String: Any])] = []
    let view = LyridParagraphView(
      emit: { name, payload in events.append((name, payload)) },
      invalidateSize: {}
    )
    view.update([
      "storyId": richStoryId,
      "textVersion": 7,
      "paragraphIndex": 0,
      "text": emojiParagraph,
      "block": ["kind": "heading", "level": 2],
      "selectable": true,
      "accessibilityHint": "Open note for heading",
    ])

    let textView = try XCTUnwrap(view.activeTextView)
    XCTAssertTrue(textView.accessibilityTraits.contains(.header))
    XCTAssertTrue(textView.accessibilityTraits.contains(.staticText))
    XCTAssertEqual(textView.accessibilityHint, "Open note for heading")

    let marginAction = try XCTUnwrap(
      textView.accessibilityCustomActions?.first(where: { $0.name == "Open margin note" })
    )
    XCTAssertEqual(marginAction.actionHandler?(marginAction), true)
    XCTAssertEqual(events.last?.0, "openMargin")
    XCTAssertEqual(events.last?.1["version"] as? Int, 1)
    XCTAssertEqual(events.last?.1["storyId"] as? String, richStoryId)
    XCTAssertEqual(events.last?.1["textVersion"] as? Int, 7)
    XCTAssertEqual(events.last?.1["paragraphIndex"] as? Int, 0)

    // Selection over astral UTF-16 range emits exact half-open UTF-16 offsets.
    textView.selectedRange = NSRange(location: 9, length: 14)
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.last?.0, "selectionChanged")
    XCTAssertEqual(events.last?.1["version"] as? Int, 1)
    XCTAssertEqual(events.last?.1["start"] as? Int, 9)
    XCTAssertEqual(events.last?.1["length"] as? Int, 14)

    // Clear selection command resets selection and notifies once with length 0.
    view.command("clearSelection", [])
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.last?.0, "selectionChanged")
    XCTAssertEqual(events.last?.1["length"] as? Int, 0)

    // Subsequent zero-length caret moves stay suppressed after the first clear.
    let countAfterClear = events.count
    textView.selectedRange = NSRange(location: 3, length: 0)
    view.textViewDidChangeSelection(textView)
    textView.selectedRange = NSRange(location: 12, length: 0)
    view.textViewDidChangeSelection(textView)
    XCTAssertEqual(events.count, countAfterClear)

    // Identity-only update clears stale selection without re-typesetting or emitting stale events.
    textView.selectedRange = NSRange(location: 9, length: 14)
    view.textViewDidChangeSelection(textView)
    let countBeforeIdentityUpdate = events.count
    view.update(["textVersion": 8])
    XCTAssertEqual(textView.selectedRange.length, 0)
    XCTAssertEqual(events.count, countBeforeIdentityUpdate)

    // Overflowing Double integer props fail closed to 0 without trapping.
    view.update(["textVersion": pow(2.0, 63.0), "paragraphIndex": pow(2.0, 63.0)])
    XCTAssertEqual(marginAction.actionHandler?(marginAction), true)
    XCTAssertEqual(events.last?.0, "openMargin")
    XCTAssertEqual(events.last?.1["textVersion"] as? Int, 0)
    XCTAssertEqual(events.last?.1["paragraphIndex"] as? Int, 0)

    // Link activation enforces scheme allowlist and explicit HTTP(S) authority.
    XCTAssertFalse(view.activateLink(try XCTUnwrap(URL(string: "javascript:alert(1)"))))
    XCTAssertFalse(view.activateLink(try XCTUnwrap(URL(string: "file:///tmp/secret"))))
    XCTAssertFalse(view.activateLink(try XCTUnwrap(URL(string: "http:example.com"))))
    XCTAssertTrue(view.activateLink(try XCTUnwrap(URL(string: "https://example.com/wait"))))
    XCTAssertEqual(events.last?.0, "linkActivated")
    XCTAssertEqual(events.last?.1["url"] as? String, "https://example.com/wait")

    // Switching to body block removes the header trait.
    view.update(["block": ["kind": "body"]])
    XCTAssertFalse(textView.accessibilityTraits.contains(.header))
  }

  func testRecyclesTextViewOnWindowDetachAndReattach() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
    view.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": emojiParagraph,
    ])
    view.frame = CGRect(x: 0, y: 0, width: 340, height: 40)
    window.addSubview(view)
    view.layoutIfNeeded()
    XCTAssertNotNil(view.activeTextView)

    view.removeFromSuperview()
    XCTAssertNil(view.activeTextView)
    XCTAssertGreaterThanOrEqual(EffectParagraphTextPool.shared.idleCount, 1)

    window.addSubview(view)
    view.layoutIfNeeded()
    XCTAssertEqual(view.activeTextView?.attributedText.string, emojiParagraph)
    XCTAssertGreaterThan(view.intrinsicContentSize.height, 0)
    view.removeFromSuperview()
  }

  func testExplicitThemeControlsMarkAndWashContrastIndependentlyOfSystemAppearance() throws {
    let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
    let lightTraits = UITraitCollection(userInterfaceStyle: .light)
    let darkTraits = UITraitCollection(userInterfaceStyle: .dark)

    // Explicit dark theme under OS Light Mode must resolve dark-theme mark tints.
    view.traitOverrides.userInterfaceStyle = .light
    view.updateTraitsIfNeeded()
    view.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": emojiParagraph,
      "theme": "night",
      "wash": true,
      "marks": [
        ["start": 0, "length": 4, "kind": "underline", "color": "graphite"]
      ],
    ])
    let textView = try XCTUnwrap(view.activeTextView)
    let nightUnderline = try XCTUnwrap(
      textView.attributedText.attribute(.underlineColor, at: 0, effectiveRange: nil) as? UIColor
    ).resolvedColor(with: lightTraits)
    var red: CGFloat = 0
    var alpha: CGFloat = 0
    XCTAssertTrue(nightUnderline.getRed(&red, green: nil, blue: nil, alpha: &alpha))
    XCTAssertEqual(red, CGFloat(0xB5) / 255, accuracy: 0.01)

    let nightWash = try XCTUnwrap(
      textView.attributedText.attribute(.backgroundColor, at: 0, effectiveRange: nil) as? UIColor
    ).resolvedColor(with: lightTraits)
    XCTAssertTrue(nightWash.getRed(&red, green: nil, blue: nil, alpha: &alpha))
    XCTAssertEqual(alpha, 0.26, accuracy: 0.01)

    // Explicit light theme under OS Dark Mode must resolve light-theme mark tints.
    view.traitOverrides.userInterfaceStyle = .dark
    view.updateTraitsIfNeeded()
    view.update(["theme": "paper"])
    let paperUnderline = try XCTUnwrap(
      textView.attributedText.attribute(.underlineColor, at: 0, effectiveRange: nil) as? UIColor
    ).resolvedColor(with: darkTraits)
    XCTAssertTrue(paperUnderline.getRed(&red, green: nil, blue: nil, alpha: &alpha))
    XCTAssertEqual(red, CGFloat(0x55) / 255, accuracy: 0.01)

    let paperWash = try XCTUnwrap(
      textView.attributedText.attribute(.backgroundColor, at: 0, effectiveRange: nil) as? UIColor
    ).resolvedColor(with: darkTraits)
    XCTAssertTrue(paperWash.getRed(&red, green: nil, blue: nil, alpha: &alpha))
    XCTAssertEqual(alpha, 0.45, accuracy: 0.01)

    // Auto theme still adapts dynamically to the resolved trait collection.
    view.update(["theme": "auto"])
    let autoUnderline = try XCTUnwrap(
      textView.attributedText.attribute(.underlineColor, at: 0, effectiveRange: nil) as? UIColor
    )
    XCTAssertTrue(
      autoUnderline.resolvedColor(with: lightTraits).getRed(&red, green: nil, blue: nil, alpha: nil)
    )
    XCTAssertEqual(red, CGFloat(0x55) / 255, accuracy: 0.01)
    XCTAssertTrue(
      autoUnderline.resolvedColor(with: darkTraits).getRed(&red, green: nil, blue: nil, alpha: nil)
    )
    XCTAssertEqual(red, CGFloat(0xB5) / 255, accuracy: 0.01)
  }

  func testLinkHitTestingDetectsLinksStartingAtOffsetZero() throws {
    let view = LyridParagraphView(emit: { _, _ in }, invalidateSize: {})
    view.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": emojiParagraph,
      "spans": [
        ["start": 0, "length": 4, "link": "https://example.com/start"]
      ],
    ])
    view.frame = CGRect(x: 0, y: 0, width: 320, height: 100)
    view.layoutSubviews()

    let textView = try XCTUnwrap(view.activeTextView)
    textView.layoutManager.ensureLayout(for: textView.textContainer)

    let firstGlyphRect = textView.layoutManager.boundingRect(
      forGlyphRange: NSRange(location: 0, length: 1),
      in: textView.textContainer
    )
    XCTAssertTrue(view.hasLink(at: CGPoint(x: firstGlyphRect.minX, y: firstGlyphRect.midY)))

    let nonLinkGlyph = textView.layoutManager.glyphIndexForCharacter(at: 29)
    let nonLinkRect = textView.layoutManager.boundingRect(
      forGlyphRange: NSRange(location: nonLinkGlyph, length: 1),
      in: textView.textContainer
    )
    XCTAssertFalse(view.hasLink(at: CGPoint(x: nonLinkRect.midX, y: nonLinkRect.midY)))
    XCTAssertFalse(view.hasLink(at: CGPoint(x: 300, y: 95)))
  }

  func testLegibilityWeightReflowsAndAppearanceSwitchPreservesSelection() throws {
    var invalidations = 0
    let view = LyridParagraphView(
      emit: { _, _ in },
      invalidateSize: { invalidations += 1 }
    )
    let wrappedText =
      "A clear morning across the harbour lets the ferry line up with the stone pier while readers check the tide table beside the rail, watch the wake settle along the wooden pilings, and keep short notes in the margin before the crossing bell rings."

    view.traitOverrides.userInterfaceStyle = .light
    view.traitOverrides.legibilityWeight = .regular
    view.updateTraitsIfNeeded()
    view.update([
      "storyId": richStoryId,
      "textVersion": 1,
      "paragraphIndex": 0,
      "text": wrappedText,
      "block": ["kind": "body"],
      "fontSize": 18,
    ])
    view.frame = CGRect(x: 0, y: 0, width: 200, height: 10)
    view.layoutSubviews()

    let textView = try XCTUnwrap(view.activeTextView)
    let regularHeight = view.intrinsicContentSize.height
    let initialSelection = NSRange(location: 8, length: 14)
    textView.selectedRange = initialSelection
    view.textViewDidChangeSelection(textView)

    let countBeforeStyleSwitch = invalidations
    view.traitOverrides.userInterfaceStyle = .dark
    view.updateTraitsIfNeeded()
    XCTAssertEqual(textView.selectedRange, initialSelection)
    XCTAssertEqual(invalidations, countBeforeStyleSwitch)

    view.traitOverrides.legibilityWeight = .bold
    view.updateTraitsIfNeeded()
    XCTAssertEqual(textView.selectedRange, initialSelection)
    let boldHeight = view.intrinsicContentSize.height
    XCTAssertGreaterThan(boldHeight, regularHeight)
    XCTAssertEqual(invalidations, countBeforeStyleSwitch + 1)
  }
}
