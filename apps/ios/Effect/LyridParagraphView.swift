import EffectUINative
import UIKit

/// Thin TextKit 1 paragraph primitive hosted inside Effect UI via `EffectUI.register`.
@MainActor
public final class LyridParagraphView: UIView, EffectUIHostedView, UITextViewDelegate,
  UIGestureRecognizerDelegate
{
  public static let viewName = "LyridParagraphView"
  public static let eventVersion = 1
  static let initialTag = 77

  public static let registeredProps: [String] = [
    "storyId",
    "textVersion",
    "paragraphIndex",
    "text",
    "block",
    "spans",
    "marks",
    "wash",
    "theme",
    "typeface",
    "fontSize",
    "lineSpacing",
    "justified",
    "indented",
    "dropCap",
    "dropLines",
    "clearSelection",
    "selectable",
    "accessibilityLabel",
    "accessibilityHint",
  ]

  private let emitEvent: (String, [String: Any]) -> Void
  private let requestResize: () -> Void

  private var props: [String: Any] = [:]
  private var storyId = ""
  private var textVersion = 0
  private var paragraphIndex = 0
  private var config = ParagraphRenderConfig.empty
  private var isSelectableEnabled = true
  private var customAccessibilityLabel: String?
  private var customAccessibilityHint: String?

  private var textView: UITextView?
  private var tapRecognizer: UITapGestureRecognizer?
  private var traitRegistration: (any UITraitChangeRegistration)?

  private var wasInWindow = false
  private var isUpdatingContent = false
  private var lastEmittedSelection: NSRange?
  private var lastClearSelection = 0
  private var measuredHeight: CGFloat = 0
  private var lastMeasuredWidth: CGFloat = 0
  private var needsHeightRemeasure = true

  public var activeTextView: UITextView? { textView }

  public convenience init(context: EffectUIContext) {
    self.init(
      emit: { name, payload in context.emit(name, payload) },
      invalidateSize: { context.invalidateSize() }
    )
  }

  public init(
    emit: @escaping (String, [String: Any]) -> Void,
    invalidateSize: @escaping () -> Void
  ) {
    self.emitEvent = emit
    self.requestResize = invalidateSize
    super.init(frame: .zero)
    backgroundColor = .clear
    isAccessibilityElement = false
    attachTextViewIfNeeded()
    traitRegistration = registerForTraitChanges(
      [UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]
    ) { (self: LyridParagraphView, previous: UITraitCollection) in
      self.handleTraitChange(previous: previous)
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  public override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: measuredHeight)
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      wasInWindow = true
      if textView == nil {
        attachTextViewIfNeeded()
        applyRenderedContent()
        updateMeasuredHeight(notifyHostIfChanged: true)
      }
    } else if wasInWindow {
      detachTextViewToPool()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    textView?.frame = bounds
    let width = bounds.width
    guard width > 0 else { return }
    let rounded = Self.roundedWidth(width)
    guard needsHeightRemeasure || abs(rounded - lastMeasuredWidth) > 0.25 else { return }
    updateMeasuredHeight(notifyHostIfChanged: true)
  }

  public func update(_ changed: [String: Any]) {
    for (key, value) in changed {
      if value is NSNull {
        props.removeValue(forKey: key)
      } else {
        props[key] = value
      }
    }

    let nextStoryId = props["storyId"] as? String ?? ""
    let nextTextVersion = max(0, Self.parseInt(props["textVersion"]) ?? 0)
    let nextParagraphIndex = max(0, Self.parseInt(props["paragraphIndex"]) ?? 0)
    let identityChanged =
      nextStoryId != storyId || nextTextVersion != textVersion
      || nextParagraphIndex != paragraphIndex

    storyId = nextStoryId
    textVersion = nextTextVersion
    paragraphIndex = nextParagraphIndex

    var nextConfig = ParagraphRenderConfig(
      text: props["text"] as? String ?? "",
      block: Self.parseBlock(props["block"]),
      spans: Self.parseSpans(props["spans"]),
      marks: Self.parseMarks(props["marks"]),
      wash: Self.parseBool(props["wash"]) ?? false,
      theme: (props["theme"] as? String).flatMap(ParagraphTheme.init(rawValue:)) ?? .auto,
      typeface: (props["typeface"] as? String).flatMap(ParagraphTypeface.init(rawValue:)) ?? .serif,
      fontSize: Self.parseDouble(props["fontSize"]).map { CGFloat($0) } ?? 18,
      lineSpacing: Self.parseDouble(props["lineSpacing"]).map { CGFloat($0) } ?? 0.32,
      justified: Self.parseBool(props["justified"]) ?? false,
      indented: Self.parseBool(props["indented"]) ?? false
    )
    nextConfig.dropCap = props["dropCap"] as? String ?? "off"
    nextConfig.dropLines = min(5, max(2, Self.parseInt(props["dropLines"]) ?? 3))

    let nextSelectable = Self.parseBool(props["selectable"]) ?? true
    let nextAccessibilityLabel = props["accessibilityLabel"] as? String
    let nextAccessibilityHint = props["accessibilityHint"] as? String
    let nextClearSelection = max(0, Self.parseInt(props["clearSelection"]) ?? 0)
    let clearSelectionRequested = nextClearSelection != lastClearSelection
    lastClearSelection = nextClearSelection

    let textChanged = !nextConfig.text.utf16.elementsEqual(config.text.utf16)
    var contentChanged =
      textChanged || nextConfig.block != config.block || nextConfig.wash != config.wash
      || !nextConfig.spans.elementsEqual(
        config.spans,
        by: {
          $0 == $1 && ($0.link ?? "").utf16.elementsEqual(($1.link ?? "").utf16)
        }
      )
      || !nextConfig.marks.elementsEqual(
        config.marks,
        by: { $0 == $1 && $0.color.utf16.elementsEqual($1.color.utf16) }
      )
    if case let (.item(nextMarker, _), .item(marker, _)) = (nextConfig.block, config.block) {
      contentChanged = contentChanged || !nextMarker.utf16.elementsEqual(marker.utf16)
    }
    let preserveSelection =
      !clearSelectionRequested && !identityChanged && !contentChanged && isSelectableEnabled
      && nextSelectable && (textView?.selectedRange.length ?? 0) > 0
    let visualChanged = nextConfig != config || contentChanged
    let accessibilityChanged =
      nextAccessibilityLabel != customAccessibilityLabel
      || nextAccessibilityHint != customAccessibilityHint
      || nextConfig.block != config.block
      || textChanged

    config = nextConfig
    isSelectableEnabled = nextSelectable
    customAccessibilityLabel = nextAccessibilityLabel
    customAccessibilityHint = nextAccessibilityHint

    attachTextViewIfNeeded()

    if let textView {
      textView.isSelectable = isSelectableEnabled
      if !isSelectableEnabled && textView.selectedRange.length > 0 {
        isUpdatingContent = true
        textView.selectedRange = NSRange(location: 0, length: 0)
        isUpdatingContent = false
        lastEmittedSelection = nil
      }
    }

    if clearSelectionRequested, let textView {
      if textView.isFirstResponder {
        textView.resignFirstResponder()
      }
      isUpdatingContent = true
      textView.selectedRange = NSRange(location: 0, length: 0)
      isUpdatingContent = false
      lastEmittedSelection = nil
    }

    if identityChanged || (visualChanged && !preserveSelection) {
      lastEmittedSelection = nil
    }

    if visualChanged || textView?.attributedText == nil {
      applyRenderedContent(preserveSelection: preserveSelection)
      needsHeightRemeasure = true
      updateMeasuredHeight(notifyHostIfChanged: false)
    } else if identityChanged, let textView, textView.selectedRange.length > 0 {
      isUpdatingContent = true
      if textView.isFirstResponder {
        textView.resignFirstResponder()
      }
      textView.selectedRange = NSRange(location: 0, length: 0)
      isUpdatingContent = false
    }

    if accessibilityChanged || visualChanged {
      applyAccessibility()
    }
  }

  public func command(_ name: String, _ args: [Any]) {
    if name == "clearSelection", let textView {
      if textView.isFirstResponder {
        textView.resignFirstResponder()
      }
      if textView.selectedRange.length > 0 {
        textView.selectedRange = NSRange(location: 0, length: 0)
      }
    }
  }

  /// Validates a link URL against allowed schemes and emits `linkActivated`.
  @discardableResult
  public func activateLink(_ url: URL) -> Bool {
    guard let safe = ParagraphTypesetter.safeLinkURL(url.absoluteString) else {
      return false
    }
    emit("linkActivated", extra: ["url": safe.absoluteString])
    return true
  }

  // MARK: - UITextViewDelegate

  public func textView(
    _ textView: UITextView,
    primaryActionFor textItem: UITextItem,
    defaultAction: UIAction
  ) -> UIAction? {
    guard case .link(let url) = textItem.content else {
      return defaultAction
    }
    guard ParagraphTypesetter.safeLinkURL(url.absoluteString) != nil else {
      return UIAction { _ in }
    }
    return UIAction { [weak self] _ in
      self?.activateLink(url)
    }
  }

  public func textViewDidChangeSelection(_ textView: UITextView) {
    guard !isUpdatingContent, isSelectableEnabled else { return }
    let selected = textView.selectedRange
    guard
      let valid = ParagraphTypesetter.validatedUTF16Range(
        location: selected.location,
        length: selected.length,
        in: config.text
      )
    else { return }
    if valid.length == 0 {
      guard lastEmittedSelection != nil else { return }
      lastEmittedSelection = nil
      emit("selectionChanged", extra: ["start": valid.location, "length": 0])
      return
    }
    guard lastEmittedSelection != valid else { return }
    lastEmittedSelection = valid
    emit("selectionChanged", extra: ["start": valid.location, "length": valid.length])
  }

  // MARK: - UIGestureRecognizerDelegate

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    otherGestureRecognizer is UITapGestureRecognizer
  }

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    (otherGestureRecognizer as? UITapGestureRecognizer)?.numberOfTapsRequired ?? 0 > 1
  }

  // MARK: - Private

  private func attachTextViewIfNeeded() {
    guard textView == nil else { return }
    let view = EffectParagraphTextPool.shared.dequeue()
    view.delegate = self
    view.isSelectable = isSelectableEnabled
    view.frame = bounds
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = self
    view.addGestureRecognizer(tap)
    addSubview(view)
    textView = view
    tapRecognizer = tap
    applyAccessibility()
  }

  private func detachTextViewToPool() {
    guard let view = textView else { return }
    if let tap = tapRecognizer {
      view.removeGestureRecognizer(tap)
      tapRecognizer = nil
    }
    view.removeFromSuperview()
    EffectParagraphTextPool.shared.enqueue(view)
    textView = nil
  }

  private func handleTraitChange(previous: UITraitCollection) {
    let categoryChanged =
      previous.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory
    let weightChanged = previous.legibilityWeight != traitCollection.legibilityWeight
    guard categoryChanged || weightChanged else { return }
    applyRenderedContent(preserveSelection: true)
    needsHeightRemeasure = true
    updateMeasuredHeight(notifyHostIfChanged: true)
  }

  private func applyRenderedContent(preserveSelection: Bool = false) {
    guard let textView else { return }
    let previousSelection =
      preserveSelection ? textView.selectedRange : NSRange(location: 0, length: 0)
    isUpdatingContent = true
    defer { isUpdatingContent = false }
    textView.linkTextAttributes = [
      .underlineStyle: NSUnderlineStyle.single.rawValue,
      .underlineColor: ParagraphTypesetter.mutedColor(for: config.theme),
    ]
    textView.attributedText = ParagraphTypesetter.attributedString(
      for: config,
      traitCollection: traitCollection
    )
    textView.selectedRange = previousSelection
    placeInitial(in: textView)
  }

  private func placeInitial(in view: UITextView) {
    let badge = view.viewWithTag(Self.initialTag) as? UILabel
    guard let initial = config.initial else {
      badge?.removeFromSuperview()
      view.textContainer.exclusionPaths = []
      return
    }
    let size = UIFontMetrics(forTextStyle: .body).scaledValue(
      for: config.fontSize, compatibleWith: traitCollection)
    let height = size * (1.2 + config.lineSpacing) * CGFloat(config.dropLines)
    let label = badge ?? UILabel()
    label.tag = Self.initialTag
    label.isAccessibilityElement = false
    label.text = String(initial)
    label.textColor = ParagraphTypesetter.inkColor(for: config.theme)
    label.font = ParagraphTypesetter.initialFont(for: config, size: height * 0.98)
    label.sizeToFit()
    label.frame = CGRect(x: 0, y: 0, width: label.bounds.width, height: height)
    label.baselineAdjustment = .alignCenters
    if badge == nil { view.addSubview(label) }
    view.textContainer.exclusionPaths = [
      UIBezierPath(
        rect: CGRect(
          x: 0, y: 0, width: label.bounds.width + size * 0.3, height: height - size * 0.3))
    ]
  }

  private func applyAccessibility() {
    guard let textView else { return }
    var traits: UIAccessibilityTraits = [.staticText]
    if case .heading = config.block {
      traits.insert(.header)
    }
    textView.accessibilityTraits = traits
    textView.accessibilityLabel = customAccessibilityLabel
    textView.accessibilityHint = customAccessibilityHint ?? "Double-tap to open margin note"
    textView.accessibilityCustomActions = [
      UIAccessibilityCustomAction(name: "Open margin note") { [weak self] _ in
        guard let self else { return false }
        self.emit("openMargin")
        return true
      }
    ]
  }

  private func updateMeasuredHeight(notifyHostIfChanged: Bool) {
    let width = bounds.width
    let nextHeight: CGFloat
    if config.text.isEmpty {
      nextHeight = 0
      lastMeasuredWidth = width > 0 ? Self.roundedWidth(width) : 0
      needsHeightRemeasure = width <= 0
    } else if width > 0 {
      let rounded = Self.roundedWidth(width)
      nextHeight = measureHeight(forWidth: width, roundedWidth: rounded)
      lastMeasuredWidth = rounded
      needsHeightRemeasure = false
    } else {
      nextHeight = measureUnconstrainedHeight()
      lastMeasuredWidth = 0
      needsHeightRemeasure = true
    }

    let changed = abs(nextHeight - measuredHeight) > 0.5
    measuredHeight = nextHeight
    if changed && notifyHostIfChanged {
      requestResize()
    }
  }

  private func measureHeight(forWidth width: CGFloat, roundedWidth: CGFloat) -> CGFloat {
    let key = EffectParagraphLayoutCache.Key(
      config: config,
      width: roundedWidth,
      contentSizeCategory: traitCollection.preferredContentSizeCategory,
      legibilityWeight: traitCollection.legibilityWeight
    )
    if let cached = EffectParagraphLayoutCache.shared.height(for: key) {
      return cached
    }
    guard let textView else { return measuredHeight }
    let limit = CGSize(width: width, height: .greatestFiniteMagnitude)
    var height = ceil(max(0, textView.sizeThatFits(limit).height))
    if let letter = textView.viewWithTag(Self.initialTag) {
      textView.textContainer.size = limit
      textView.layoutManager.ensureLayout(for: textView.textContainer)
      let used = textView.layoutManager.usedRect(for: textView.textContainer)
      height = ceil(max(letter.frame.maxY, used.maxY))
    }
    EffectParagraphLayoutCache.shared.store(height, for: key)
    return height
  }

  private func measureUnconstrainedHeight() -> CGFloat {
    guard let textView else { return 0 }
    let fitted = textView.sizeThatFits(
      CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    )
    return ceil(max(0, fitted.height))
  }

  /// Reports whether `point` (in this view's coordinate space) hits a rendered link.
  public func hasLink(at point: CGPoint) -> Bool {
    guard let textView, textView.attributedText.length > 0 else { return false }
    let layoutManager = textView.layoutManager
    let textContainer = textView.textContainer
    layoutManager.ensureLayout(for: textContainer)
    guard layoutManager.numberOfGlyphs > 0 else { return false }
    let localPoint = convert(point, to: textView)
    let containerPoint = CGPoint(
      x: localPoint.x - textView.textContainerInset.left,
      y: localPoint.y - textView.textContainerInset.top
    )
    let glyph = layoutManager.glyphIndex(
      for: containerPoint,
      in: textContainer,
      fractionOfDistanceThroughGlyph: nil
    )
    guard glyph < layoutManager.numberOfGlyphs else { return false }
    let glyphRect = layoutManager.boundingRect(
      forGlyphRange: NSRange(location: glyph, length: 1),
      in: textContainer
    )
    guard glyphRect.insetBy(dx: -8, dy: -8).contains(containerPoint) else { return false }
    let index = layoutManager.characterIndexForGlyph(at: glyph)
    guard index < textView.attributedText.length else { return false }
    return textView.attributedText.attribute(.link, at: index, effectiveRange: nil) != nil
  }

  @objc private func handleTap(_ tap: UITapGestureRecognizer) {
    guard let textView, textView.selectedRange.length == 0,
      !hasLink(at: tap.location(in: self))
    else { return }
    if textView.isFirstResponder {
      textView.resignFirstResponder()
    }
    emit("openMargin")
  }

  private func emit(_ name: String, extra: [String: Any] = [:]) {
    guard !storyId.isEmpty else { return }
    var payload: [String: Any] = [
      "version": Self.eventVersion,
      "storyId": storyId,
      "textVersion": textVersion,
      "paragraphIndex": paragraphIndex,
    ]
    for (key, value) in extra {
      payload[key] = value
    }
    emitEvent(name, payload)
  }

  private static func roundedWidth(_ width: CGFloat) -> CGFloat {
    (width * 2).rounded() / 2
  }

  private static func parseBool(_ raw: Any?) -> Bool? {
    guard let number = raw as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
      return nil
    }
    return number.boolValue
  }

  private static func parseDouble(_ raw: Any?) -> Double? {
    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
      return nil
    }
    let value = number.doubleValue
    return value.isFinite ? value : nil
  }

  private static func parseInt(_ raw: Any?) -> Int? {
    guard let value = parseDouble(raw) else { return nil }
    return Int(exactly: value)
  }

  private static func parseBlock(_ raw: Any?) -> ParagraphBlock {
    guard let dict = raw as? [String: Any], let kind = dict["kind"] as? String else {
      return .body
    }
    switch kind {
    case "heading":
      return .heading(level: parseInt(dict["level"]) ?? 1)
    case "quote":
      return .quote
    case "item":
      return .item(
        marker: dict["marker"] as? String ?? "",
        depth: max(0, parseInt(dict["depth"]) ?? 0)
      )
    case "code":
      return .code
    case "caption":
      return .caption
    case "cell":
      return .cell(
        row: max(0, parseInt(dict["row"]) ?? 0),
        column: max(0, parseInt(dict["column"]) ?? 0),
        header: parseBool(dict["header"]) ?? false
      )
    default:
      return .body
    }
  }

  private static func parseSpans(_ raw: Any?) -> [ParagraphSpan] {
    guard let items = raw as? [[String: Any]] else { return [] }
    return items.compactMap { item in
      guard let start = parseInt(item["start"]), let length = parseInt(item["length"]),
        start >= 0, length > 0
      else { return nil }
      return ParagraphSpan(
        start: start,
        length: length,
        bold: parseBool(item["bold"]) ?? false,
        italic: parseBool(item["italic"]) ?? false,
        code: parseBool(item["code"]) ?? false,
        struck: parseBool(item["struck"]) ?? false,
        raised: parseBool(item["raised"]) ?? false,
        lowered: parseBool(item["lowered"]) ?? false,
        link: item["link"] as? String
      )
    }
  }

  private static func parseMarks(_ raw: Any?) -> [ParagraphMark] {
    guard let items = raw as? [[String: Any]] else { return [] }
    return items.compactMap { item in
      guard let start = parseInt(item["start"]), let length = parseInt(item["length"]),
        start >= 0, length > 0,
        let rawKind = item["kind"] as? String,
        let kind = ParagraphMarkKind(rawValue: rawKind),
        let color = item["color"] as? String
      else { return nil }
      return ParagraphMark(start: start, length: length, kind: kind, color: color)
    }
  }
}
