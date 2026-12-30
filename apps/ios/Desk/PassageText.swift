import QuartzCore
import SwiftUI

struct SpokenLine: Equatable {
  let center: CGFloat

  @MainActor static func center(in view: UITextView, range: NSRange, progress: Double) -> CGFloat? {
    let length = view.attributedText.length
    guard range.location >= 0, range.location <= length, range.length > 0,
      range.length <= length - range.location,
      let start = view.position(from: view.beginningOfDocument, offset: range.location)
    else { return nil }
    let first = view.caretRect(for: start).midY
    guard progress.isFinite, progress > 0,
      let end = view.position(from: start, offset: range.length)
    else { return first }
    let last = view.caretRect(for: end).midY
    return first + max(0, last - first) * min(1, progress)
  }

  func target(top: CGFloat, origin: CGFloat, height: CGFloat) -> CGFloat? {
    guard height > 0 else { return nil }
    let position = top + center
    guard position > height * 0.73 || position < 0 else { return nil }
    return max(0, origin + center - height * 0.32)
  }
}

/// Recycles configured UITextView instances across LazyVStack viewport teardown/creation so
/// scrolling avoids synchronous TextKit 2 + UITextInteraction allocation spikes on the main thread.
@MainActor final class PassageTextPool {
  static let shared = PassageTextPool()
  private var idle = [UITextView]()
  private let maxCapacity = 28
  private var prewarmTask: Task<Void, Never>?

  var idleCount: Int { idle.count }

  func dequeue() -> (view: UITextView, reused: Bool) {
    if let view = idle.popLast() {
      return (view, true)
    }
    return (Self.makeConfiguredTextView(), false)
  }

  func enqueue(_ view: UITextView) {
    if view.isFirstResponder { view.resignFirstResponder() }
    view.delegate = nil
    view.selectedRange = NSRange(location: 0, length: 0)
    view.viewWithTag(Typesetter.initialTag)?.removeFromSuperview()
    view.textContainer.exclusionPaths = []
    if idle.count < maxCapacity {
      idle.append(view)
    }
  }

  func prewarm(count: Int = 10) {
    let target = min(count, maxCapacity)
    guard prewarmTask == nil, idle.count < target else { return }
    prewarmTask = Task { @MainActor [weak self] in
      defer { if !Task.isCancelled { self?.prewarmTask = nil } }
      while let self, !Task.isCancelled, self.idle.count < target {
        await Task.yield()
        guard !Task.isCancelled, self.idle.count < target else { break }
        self.idle.append(Self.makeConfiguredTextView())
      }
    }
  }

  func drain() {
    prewarmTask?.cancel()
    prewarmTask = nil
    idle.removeAll()
    PassageLabelPool.shared.drain()
    PassageLayoutCache.shared.clear()
  }

  private static func makeConfiguredTextView() -> UITextView {
    // TextKit 1 avoids TextKit 2's synchronous paragraph/fragment tree rebuild spikes when
    // attributedText is reassigned on recycled views during 120 Hz scrolling.
    let view = UITextView(usingTextLayoutManager: false)
    view.isEditable = false
    view.isScrollEnabled = false
    view.scrollsToTop = false
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return view
  }
}

/// Caches measured paragraph sizes across UITextView recycles so scrolling back and forth avoids
/// repeated TextKit 2 sizeThatFits layout passes.
@MainActor final class PassageLayoutCache {
  static let shared = PassageLayoutCache()

  struct Key: Hashable {
    let line: String
    let look: LineLook?
    let choice: TypeChoice
    let size: CGFloat
    let opening: Bool
    let isLabel: Bool
    let width: CGFloat
  }

  private var entries = [Key: CGSize]()
  private var order = [Key]()
  private let maxEntries = 400

  var count: Int { entries.count }

  func size(for key: Key) -> CGSize? { entries[key] }

  func store(_ size: CGSize, for key: Key) {
    if entries[key] == nil {
      if entries.count >= maxEntries, !order.isEmpty {
        entries.removeValue(forKey: order.removeFirst())
      }
      order.append(key)
    }
    entries[key] = size
  }

  func clear() {
    entries.removeAll()
    order.removeAll()
  }
}

/// Recycles lightweight UILabel instances for non-selecting paragraphs during 120 Hz scrolling,
/// avoiding UITextView's UITextInteraction / edit-menu / accessibility setup overhead (~15x faster).
@MainActor final class PassageLabelPool {
  static let shared = PassageLabelPool()
  private var idle = [UILabel]()
  private let maxCapacity = 32

  var idleCount: Int { idle.count }

  func dequeue() -> (view: UILabel, reused: Bool) {
    if let label = idle.popLast() {
      return (label, true)
    }
    let label = UILabel()
    label.numberOfLines = 0
    label.lineBreakMode = .byWordWrapping
    label.backgroundColor = .clear
    label.isUserInteractionEnabled = true
    label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return (label, false)
  }

  func enqueue(_ label: UILabel) {
    label.attributedText = nil
    if idle.count < maxCapacity {
      idle.append(label)
    }
  }

  func prewarm(count: Int = 14) {
    let target = min(count, maxCapacity)
    while idle.count < target {
      let label = UILabel()
      label.numberOfLines = 0
      label.lineBreakMode = .byWordWrapping
      label.backgroundColor = .clear
      label.isUserInteractionEnabled = true
      label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      idle.append(label)
    }
  }

  func drain() {
    idle.removeAll()
  }
}

/// Fast UILabel-backed paragraph renderer used while scrolling/reading. Single tap opens the
/// margin (or visits tapped links); long-press seamlessly promotes the paragraph to PassageText
/// (UITextView) at the exact touch point for native selection handles and custom edit menu.
struct PassageDisplayLabel: UIViewRepresentable {
  let line: String
  var look: LineLook?
  let choice: TypeChoice
  let size: CGFloat
  var theme = DeskLook.shared.theme
  var marks = [PassageInk]()
  var remarks = [Annotation]()
  var wash: UIColor?
  var openMargin: () -> Void = {}
  var visit: ((URL) -> Void)?
  var beginSelection: (CGPoint) -> Void = { _ in }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UILabel {
    let start = CACurrentMediaTime()
    let (label, reused) = PassageLabelPool.shared.dequeue()
    let tap = UITapGestureRecognizer(
      target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
    let longPress = UILongPressGestureRecognizer(
      target: context.coordinator, action: #selector(Coordinator.longPressed(_:)))
    longPress.minimumPressDuration = 0.28
    tap.require(toFail: longPress)
    label.addGestureRecognizer(tap)
    label.addGestureRecognizer(longPress)
    context.coordinator.tapRecognizer = tap
    context.coordinator.longPressRecognizer = longPress
    ReaderDiagnostics.shared.recordPassageCreate(
      reused: reused, durationMs: (CACurrentMediaTime() - start) * 1000.0)
    return label
  }

  static func dismantleUIView(_ label: UILabel, coordinator: Coordinator) {
    if let tap = coordinator.tapRecognizer {
      label.removeGestureRecognizer(tap)
      coordinator.tapRecognizer = nil
    }
    if let longPress = coordinator.longPressRecognizer {
      label.removeGestureRecognizer(longPress)
      coordinator.longPressRecognizer = nil
    }
    coordinator.configured = false
    coordinator.cachedSize = nil
    PassageLabelPool.shared.enqueue(label)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UILabel, context: Context) -> CGSize? {
    if let width = proposal.width, width <= 0 { return nil }
    let room = proposal.width ?? CGFloat.greatestFiniteMagnitude
    let cacheWidth = room.isFinite ? (room * 2).rounded() / 2 : room
    if let cached = context.coordinator.cachedSize,
      cached.revision == context.coordinator.contentRevision,
      cached.width == cacheWidth
    {
      return cached.size
    }
    let layoutKey = PassageLayoutCache.Key(
      line: line, look: look, choice: choice, size: size, opening: false, isLabel: true,
      width: cacheWidth)
    if let cached = PassageLayoutCache.shared.size(for: layoutKey) {
      context.coordinator.cachedSize = (cacheWidth, context.coordinator.contentRevision, cached)
      return cached
    }
    let start = CACurrentMediaTime()
    let signpost = ReaderDiagnostics.signposter.beginInterval("passage_size_that_fits")
    defer {
      ReaderDiagnostics.signposter.endInterval("passage_size_that_fits", signpost)
      ReaderDiagnostics.shared.recordSizeThatFits(
        durationMs: (CACurrentMediaTime() - start) * 1000.0, dropCap: false)
    }
    let limit = CGSize(width: room, height: .greatestFiniteMagnitude)
    let measured = uiView.sizeThatFits(limit)
    let result = CGSize(width: room.isFinite ? room : ceil(measured.width), height: ceil(measured.height))
    PassageLayoutCache.shared.store(result, for: layoutKey)
    context.coordinator.cachedSize = (cacheWidth, context.coordinator.contentRevision, result)
    return result
  }

  func updateUIView(_ label: UILabel, context: Context) {
    let previous = context.coordinator.item
    context.coordinator.item = self
    guard !context.coordinator.configured || !previous.same(as: self) else {
      ReaderDiagnostics.shared.recordPassageUpdate(rebuilt: false)
      return
    }
    let start = CACurrentMediaTime()
    let signpost = ReaderDiagnostics.signposter.beginInterval("passage_rebuild")
    defer {
      ReaderDiagnostics.signposter.endInterval("passage_rebuild", signpost)
      ReaderDiagnostics.shared.recordPassageUpdate(
        rebuilt: true, durationMs: (CACurrentMediaTime() - start) * 1000.0)
    }
    context.coordinator.configured = true
    let attributed = Typesetter(
      line: line, look: look ?? LineLook(), choice: choice, size: size, marks: marks,
      remarks: remarks, wash: wash, initial: nil
    ).written()
    if look?.spans.contains(where: { $0.style.link != nil }) == true {
      let styled = NSMutableAttributedString(attributedString: attributed)
      let whole = NSRange(location: 0, length: styled.length)
      styled.enumerateAttribute(.link, in: whole) { value, range, _ in
        guard value != nil else { return }
        styled.removeAttribute(.link, range: range)
        styled.addAttributes(
          [
            .underlineStyle: NSUnderlineStyle.single.rawValue,
            .underlineColor: UIColor(DeskColor.muted),
          ], range: range)
      }
      label.attributedText = styled
    } else {
      label.attributedText = attributed
    }
    context.coordinator.contentRevision += 1
    context.coordinator.cachedSize = nil
  }

  private func same(as other: Self) -> Bool {
    line == other.line && look == other.look && choice == other.choice && size == other.size
      && theme == other.theme && marks == other.marks && wash == other.wash
      && remarks == other.remarks
  }

  @MainActor final class Coordinator: NSObject {
    var item: PassageDisplayLabel
    var configured = false
    var tapRecognizer: UITapGestureRecognizer?
    var longPressRecognizer: UILongPressGestureRecognizer?
    var contentRevision = 0
    var cachedSize: (width: CGFloat, revision: Int, size: CGSize)?

    init(_ item: PassageDisplayLabel) { self.item = item }

    @objc func tapped(_ tap: UITapGestureRecognizer) {
      guard let label = tap.view as? UILabel else { return }
      if let url = link(at: tap.location(in: label), in: label), let visit = item.visit {
        visit(url)
        return
      }
      item.openMargin()
    }

    @objc func longPressed(_ press: UILongPressGestureRecognizer) {
      guard press.state == .began, let label = press.view else { return }
      item.beginSelection(press.location(in: label))
    }

    private func link(at point: CGPoint, in label: UILabel) -> URL? {
      guard let spans = item.look?.spans, spans.contains(where: { $0.style.link != nil }),
        let attributed = label.attributedText, attributed.length > 0
      else { return nil }
      let storage = NSTextStorage(attributedString: attributed)
      let layout = NSLayoutManager()
      let container = NSTextContainer(size: label.bounds.size)
      container.lineFragmentPadding = 0
      container.maximumNumberOfLines = label.numberOfLines
      container.lineBreakMode = label.lineBreakMode
      layout.addTextContainer(container)
      storage.addLayoutManager(layout)
      let used = layout.usedRect(for: container)
      let inset = max(0, (label.bounds.height - used.height) / 2)
      let adjusted = CGPoint(x: point.x, y: point.y - inset)
      let glyph = layout.glyphIndex(
        for: adjusted, in: container, fractionOfDistanceThroughGlyph: nil)
      let glyphRect = layout.boundingRect(
        forGlyphRange: NSRange(location: glyph, length: 1), in: container)
      guard glyphRect.insetBy(dx: -8, dy: -8).contains(adjusted) else { return nil }
      let index = layout.characterIndexForGlyph(at: glyph)
      guard index < attributed.length else { return nil }
      for span in spans where span.style.link != nil {
        if index >= span.start && index < span.start + span.length,
          let raw = span.style.link, let url = URL(string: raw)
        {
          return url
        }
      }
      return nil
    }
  }
}

struct PassageText: UIViewRepresentable {
  let line: String
  var look: LineLook?
  let choice: TypeChoice
  let size: CGFloat
  var opening = false
  var theme = DeskLook.shared.theme
  var marks = [PassageInk]()
  var remarks = [Annotation]()
  var wash: UIColor?
  var openMargin: () -> Void = {}
  var mark: (NSRange, String, String) -> Void = { _, _, _ in }
  var define: (NSRange) -> Void = { _ in }
  var ask: (NSRange) -> Void = { _ in }
  var extending = false
  var extend: (NSRange) -> Void = { _ in }
  var visit: ((URL) -> Void)?
  var speaking: NSRange?
  var progress = 0.0
  var reportLine: ((CGFloat) -> Void)?
  var initialSelectionPoint: CGPoint?
  var onSelectionCleared: (() -> Void)?

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let start = CACurrentMediaTime()
    let (view, reused) = PassageTextPool.shared.dequeue()
    view.delegate = context.coordinator
    let tap = UITapGestureRecognizer(
      target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = context.coordinator
    view.addGestureRecognizer(tap)
    context.coordinator.tapRecognizer = tap
    let editMenu = UIEditMenuInteraction(delegate: context.coordinator)
    view.addInteraction(editMenu)
    context.coordinator.editMenuInteraction = editMenu
    ReaderDiagnostics.shared.recordPassageCreate(
      reused: reused, durationMs: (CACurrentMediaTime() - start) * 1000.0)
    return view
  }

  static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
    coordinator.track(nil, in: view)
    if let tap = coordinator.tapRecognizer {
      view.removeGestureRecognizer(tap)
      coordinator.tapRecognizer = nil
    }
    if let editMenu = coordinator.editMenuInteraction {
      editMenu.dismissMenu()
      view.removeInteraction(editMenu)
      coordinator.editMenuInteraction = nil
    }
    coordinator.configured = false
    coordinator.appliedInitialSelection = false
    coordinator.didSetInitialSelection = false
    coordinator.cachedSize = nil
    PassageTextPool.shared.enqueue(view)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    if let width = proposal.width, width <= 0 { return nil }
    let room = proposal.width ?? CGFloat.greatestFiniteMagnitude
    let cacheWidth = room.isFinite ? (room * 2).rounded() / 2 : room
    if let cached = context.coordinator.cachedSize,
      cached.revision == context.coordinator.contentRevision,
      cached.width == cacheWidth
    {
      return cached.size
    }
    let layoutKey = PassageLayoutCache.Key(
      line: line, look: look, choice: choice, size: size, opening: opening, isLabel: false,
      width: cacheWidth)
    if let cached = PassageLayoutCache.shared.size(for: layoutKey) {
      context.coordinator.cachedSize = (cacheWidth, context.coordinator.contentRevision, cached)
      return cached
    }
    let start = CACurrentMediaTime()
    let signpost = ReaderDiagnostics.signposter.beginInterval("passage_size_that_fits")
    let hasDropCap = !uiView.textContainer.exclusionPaths.isEmpty
    defer {
      ReaderDiagnostics.signposter.endInterval("passage_size_that_fits", signpost)
      ReaderDiagnostics.shared.recordSizeThatFits(
        durationMs: (CACurrentMediaTime() - start) * 1000.0, dropCap: hasDropCap)
    }
    let limit = CGSize(width: room, height: .greatestFiniteMagnitude)
    let result: CGSize
    if !hasDropCap || proposal.width == nil || !room.isFinite {
      result = uiView.sizeThatFits(limit)
    } else {
      uiView.textContainer.size = limit
      uiView.layoutManager.ensureLayout(for: uiView.textContainer)
      let used = uiView.layoutManager.usedRect(for: uiView.textContainer)
      let letter = uiView.viewWithTag(Typesetter.initialTag)?.frame.maxY ?? 0
      result = CGSize(width: room, height: ceil(max(letter, used.maxY)))
    }
    PassageLayoutCache.shared.store(result, for: layoutKey)
    context.coordinator.cachedSize = (cacheWidth, context.coordinator.contentRevision, result)
    return result
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let previous = context.coordinator.item
    context.coordinator.item = self
    defer {
      context.coordinator.track(speaking, progress: progress, in: view)
      if let point = initialSelectionPoint, !context.coordinator.appliedInitialSelection {
        context.coordinator.appliedInitialSelection = true
        context.coordinator.applyInitialSelection(at: point, in: view)
      }
    }
    guard !context.coordinator.configured || !previous.same(as: self) else {
      ReaderDiagnostics.shared.recordPassageUpdate(rebuilt: false)
      return
    }
    let start = CACurrentMediaTime()
    let signpost = ReaderDiagnostics.signposter.beginInterval("passage_rebuild")
    defer {
      ReaderDiagnostics.signposter.endInterval("passage_rebuild", signpost)
      ReaderDiagnostics.shared.recordPassageUpdate(
        rebuilt: true, durationMs: (CACurrentMediaTime() - start) * 1000.0)
    }
    context.coordinator.configured = true
    context.coordinator.track(nil, in: view)
    view.linkTextAttributes = [
      .underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: UIColor(DeskColor.muted),
    ]
    view.attributedText = setting.written()
    place(initial: view)
    context.coordinator.contentRevision += 1
    context.coordinator.cachedSize = nil
  }

  private func same(as other: Self) -> Bool {
    line == other.line && look == other.look && choice == other.choice && size == other.size
      && opening == other.opening && theme == other.theme && marks == other.marks
      && wash == other.wash && remarks == other.remarks
  }

  private var setting: Typesetter {
    Typesetter(
      line: line, look: look ?? LineLook(), choice: choice, size: size, marks: marks,
      remarks: remarks,
      wash: wash, initial: initial)
  }

  private var initial: Character? {
    guard opening, choice.dropCap != .off, look?.block ?? .body == .body,
      line.utf16.count > 40, let first = line.first, first.isLetter
    else { return nil }
    return first
  }

  private func place(initial view: UITextView) {
    let badge = view.viewWithTag(Typesetter.initialTag) as? UILabel
    guard let initial else {
      badge?.removeFromSuperview()
      view.textContainer.exclusionPaths = []
      return
    }
    let label = badge ?? UILabel()
    let height = size * (1.2 + choice.spacing) * CGFloat(choice.dropLines)
    label.tag = Typesetter.initialTag
    label.isAccessibilityElement = false
    label.text = String(initial)
    label.textColor = UIColor(DeskColor.ink)
    label.font = choice.dropCap.font(height * 0.98, face: choice.face)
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

  @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate,
    UIEditMenuInteractionDelegate
  {
    var item: PassageText
    var configured = false
    var appliedInitialSelection = false
    var didSetInitialSelection = false
    var tapRecognizer: UITapGestureRecognizer?
    var editMenuInteraction: UIEditMenuInteraction?
    var contentRevision = 0
    var cachedSize: (width: CGFloat, revision: Int, size: CGSize)?
    private var spokenRange: NSRange?
    private var savedBackgrounds: [(NSRange, Any?)] = []
    private var lastLine: CGFloat?
    init(_ item: PassageText) { self.item = item }

    func applyInitialSelection(at point: CGPoint, in view: UITextView, attempt: Int = 0) {
      DispatchQueue.main.asyncAfter(deadline: .now() + (attempt == 0 ? 0.0 : 0.02)) {
        [weak self, weak view] in
        guard let self, let view, self.appliedInitialSelection else { return }
        if view.window == nil || view.bounds.width <= 0 {
          guard attempt < 15 else {
            self.item.onSelectionCleared?()
            return
          }
          self.applyInitialSelection(at: point, in: view, attempt: attempt + 1)
          return
        }
        view.layoutIfNeeded()
        let range = self.wordRange(at: point, in: view)
        guard range.length > 0 else {
          self.item.onSelectionCleared?()
          return
        }
        _ = view.becomeFirstResponder()
        view.selectedRange = range
        self.didSetInitialSelection = true
        let sourcePoint =
          self.selectionRect(for: range, in: view).map { CGPoint(x: $0.midX, y: $0.minY) } ?? point
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self, weak view] in
          guard let self, let view, view.window != nil, view.selectedRange.length > 0 else { return }
          let configuration = UIEditMenuConfiguration(identifier: nil, sourcePoint: sourcePoint)
          configuration.preferredArrowDirection = .down
          self.editMenuInteraction?.presentEditMenu(with: configuration)
        }
      }
    }

    private func wordRange(at point: CGPoint, in view: UITextView) -> NSRange {
      guard let position = view.closestPosition(to: point),
        let word = view.tokenizer.rangeEnclosingPosition(
          position, with: .word, inDirection: .layout(.right))
          ?? view.tokenizer.rangeEnclosingPosition(
            position, with: .word, inDirection: .layout(.left))
          ?? view.tokenizer.rangeEnclosingPosition(
            position, with: .character, inDirection: .layout(.left))
      else { return NSRange(location: 0, length: 0) }
      let start = view.offset(from: view.beginningOfDocument, to: word.start)
      let length = view.offset(from: word.start, to: word.end)
      return NSRange(location: max(0, start), length: max(0, length))
    }

    private func selectionRect(for range: NSRange, in view: UITextView) -> CGRect? {
      guard let start = view.position(from: view.beginningOfDocument, offset: range.location),
        let end = view.position(from: start, offset: range.length),
        let textRange = view.textRange(from: start, to: end)
      else { return nil }
      let rect = view.selectionRects(for: textRange).map(\.rect)
        .filter { !$0.isNull && !$0.isInfinite && !$0.isEmpty }
        .reduce(CGRect.null) { $0.union($1) }
      return rect.isNull ? nil : rect
    }

    func editMenuInteraction(
      _ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration
    ) -> CGRect {
      guard let view = interaction.view as? UITextView, view.selectedRange.length > 0 else {
        return .null
      }
      return selectionRect(for: view.selectedRange, in: view) ?? .null
    }

    func editMenuInteraction(
      _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
      suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      guard let view = interaction.view as? UITextView, view.selectedRange.length > 0 else {
        return nil
      }
      return textView(view, editMenuForTextIn: view.selectedRange, suggestedActions: suggestedActions)
    }

    func track(_ range: NSRange?, progress: Double = 0, in view: UITextView) {
      if item.reportLine == nil || range == nil {
        lastLine = nil
      } else if let range, let y = SpokenLine.center(in: view, range: range, progress: progress) {
        if y.isFinite && lastLine != y {
          lastLine = y
          Task { @MainActor [weak self] in
            guard let self, self.lastLine == y else { return }
            self.item.reportLine?(y)
          }
        }
      }
      guard range != spokenRange else { return }
      let storage = view.textStorage
      let totalLength = storage.length
      if spokenRange != nil {
        storage.beginEditing()
        for (subrange, value) in savedBackgrounds {
          let location = min(max(0, subrange.location), totalLength)
          let length = min(max(0, subrange.length), totalLength - location)
          guard length > 0 else { continue }
          let clamped = NSRange(location: location, length: length)
          if let value {
            storage.addAttribute(.backgroundColor, value: value, range: clamped)
          } else {
            storage.removeAttribute(.backgroundColor, range: clamped)
          }
        }
        storage.endEditing()
        savedBackgrounds.removeAll(keepingCapacity: true)
        spokenRange = nil
      }
      guard let range, range.location >= 0, range.length > 0,
        NSMaxRange(range) <= totalLength,
        Range(range, in: item.line) != nil
      else { return }
      var captured: [(NSRange, Any?)] = []
      storage.enumerateAttribute(.backgroundColor, in: range, options: []) { value, subrange, _ in
        captured.append((subrange, value))
      }
      savedBackgrounds = captured
      storage.beginEditing()
      storage.addAttribute(
        .backgroundColor, value: UIColor(DeskColor.ink).withAlphaComponent(0.19), range: range)
      storage.endEditing()
      spokenRange = range
    }

    @objc func tapped(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view as? UITextView, view.selectedRange.length == 0,
        !onLink(tap.location(in: view), in: view)
      else { return }
      view.resignFirstResponder()
      item.openMargin()
    }

    private func onLink(_ point: CGPoint, in view: UITextView) -> Bool {
      guard let place = view.closestPosition(to: point),
        let range = view.tokenizer.rangeEnclosingPosition(
          place, with: .character, inDirection: .layout(.left)),
        view.firstRect(for: range).insetBy(dx: -8, dy: -8).contains(point)
      else { return false }
      let index = view.offset(from: view.beginningOfDocument, to: range.start)
      return index < view.attributedText.length
        && view.attributedText.attribute(.link, at: index, effectiveRange: nil) != nil
    }

    func textView(
      _ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction
    ) -> UIAction? {
      guard case .link(let url) = textItem.content, let visit = item.visit else {
        return defaultAction
      }
      return UIAction { _ in visit(url) }
    }

    func gestureRecognizer(
      _ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
      other is UITapGestureRecognizer
    }

    func gestureRecognizer(
      _ gesture: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
    ) -> Bool {
      (other as? UITapGestureRecognizer)?.numberOfTapsRequired ?? 0 > 1
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
      if textView.selectedRange.length == 0 {
        editMenuInteraction?.dismissMenu()
        KeyBoard.shared.scheduleClaimTopmost()
        if didSetInitialSelection {
          didSetInitialSelection = false
          item.onSelectionCleared?()
        }
      }
    }

    func textView(
      _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      guard let part = Range(range, in: item.line), !part.isEmpty else { return nil }
      let selection = String(item.line[part])
      guard !selection.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      var actions = [UIMenuElement]()
      if !item.extending {
        actions.append(
          UIAction(title: "Define", image: UIImage(systemName: "character.book.closed")) {
            [weak self] _ in self?.item.define(range)
          })
      }
      actions.append(
        UIAction(title: "Ask", image: UIImage(systemName: "text.bubble")) { [weak self] _ in
          self?.item.ask(range)
        })
      if selection.utf8.count <= 32000 {
        for kind in ["highlight", "underline"] {
          let key = "passageInk." + kind
          let preferred = UserDefaults.standard.string(forKey: key)
          let palette = PassageInk.palette(kind)
          let choices = palette.sorted { $0 == preferred && $1 != preferred }.map { color in
            UIAction(
              title: color.capitalized,
              image: UIImage(systemName: "circle.fill")?.withTintColor(
                PassageInk.tint(color).withAlphaComponent(1), renderingMode: .alwaysOriginal)
            ) { [weak self, weak textView] _ in
              UserDefaults.standard.set(color, forKey: key)
              textView?.selectedRange = NSRange(location: 0, length: 0)
              self?.item.mark(range, kind, color)
            }
          }
          actions.append(
            UIMenu(
              title: kind.capitalized,
              image: UIImage(systemName: kind == "highlight" ? "highlighter" : "underline"),
              children: choices))
        }
      }
      if !item.extending {
        actions.append(
          UIAction(
            title: "Extend to another paragraph", image: UIImage(systemName: "arrow.up.and.down")
          ) { [weak self, weak textView] _ in
            textView?.selectedRange = NSRange(location: 0, length: 0)
            self?.item.extend(range)
          })
      }
      return UIMenu(children: actions + readingActions(suggestedActions))
    }
  }
}

struct PassageMarks: View {
  @Binding var story: Story
  let index: Int
  @Environment(Library.self) private var library
  @State private var removing: PassageInk?

  var body: some View {
    ForEach(story.strokes(index)) { stroke in
      VStack(alignment: .leading, spacing: 6) {
        Text(stroke.text).font(.system(.body, design: .serif)).lineLimit(4)
        if stroke.imported {
          Label("From Readwise", systemImage: "book").font(.footnote).foregroundStyle(
            DeskColor.muted)
        } else {
          HStack {
            Menu {
              ForEach(PassageInk.palette(stroke.kind), id: \.self) { color in
                Button(color.capitalized) {
                  UserDefaults.standard.set(color, forKey: "passageInk." + stroke.kind)
                  story.ink?[stroke.id]?.color = color
                  library.save()
                }
              }
            } label: {
              HStack(spacing: 6) {
                Label(
                  stroke.kind.capitalized,
                  systemImage: stroke.kind == "highlight" ? "highlighter" : "underline")
                Circle().fill(Color(uiColor: PassageInk.tint(stroke.color).withAlphaComponent(1)))
                  .frame(width: 12, height: 12)
              }
              .frame(minHeight: 44).contentShape(Rectangle())
            }
            Spacer()
            Button("Remove", role: .destructive) {
              removing = stroke
            }
            .foregroundStyle(DeskColor.loud)
            .buttonStyle(RoomyButton())
            .accessibilityLabel("Remove " + stroke.kind)
          }.buttonStyle(.borderless)
        }
      }
    }
    .question(
      removing?.kind == "underline" ? "Remove this underline?" : "Remove this highlight?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      presenting: removing
    ) { stroke in
      Button("Remove", role: .destructive) {
        story.ink?[stroke.id] = nil
        library.save()
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("This removes the mark from this passage.")
    }
  }
}

func readingActions(_ suggested: [UIMenuElement]) -> [UIMenuElement] {
  suggested.filter { ($0 as? UIMenu)?.identifier != .lookup }
}
