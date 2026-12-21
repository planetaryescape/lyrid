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

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let view = UITextView()
    view.delegate = context.coordinator
    view.isEditable = false
    let tap = UITapGestureRecognizer(
      target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = context.coordinator
    view.addGestureRecognizer(tap)
    view.isScrollEnabled = false
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return view
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    if let width = proposal.width, width <= 0 { return nil }
    let room = proposal.width ?? CGFloat.greatestFiniteMagnitude
    let limit = CGSize(width: room, height: .greatestFiniteMagnitude)
    guard !uiView.textContainer.exclusionPaths.isEmpty, let width = proposal.width,
      width.isFinite, width < CGFloat.greatestFiniteMagnitude
    else { return uiView.sizeThatFits(limit) }

    let storage = NSTextContentStorage()
    let layout = NSTextLayoutManager()
    storage.addTextLayoutManager(layout)
    let container = NSTextContainer(size: limit)
    container.lineFragmentPadding = uiView.textContainer.lineFragmentPadding
    container.exclusionPaths = uiView.textContainer.exclusionPaths
    layout.textContainer = container
    storage.textStorage = NSTextStorage(attributedString: uiView.attributedText)
    layout.ensureLayout(for: storage.documentRange)
    let letter = uiView.viewWithTag(Typesetter.initialTag)?.frame.maxY ?? 0
    return CGSize(width: width, height: ceil(max(letter, layout.usageBoundsForTextContainer.maxY)))
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let previous = context.coordinator.item
    context.coordinator.item = self
    defer { context.coordinator.track(speaking, progress: progress, in: view) }
    guard view.attributedText.length == 0 || !previous.same(as: self) else { return }
    context.coordinator.track(nil, in: view)
    view.linkTextAttributes = [
      .underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: UIColor(DeskColor.muted),
    ]
    view.attributedText = setting.written()
    place(initial: view)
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

  @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
    var item: PassageText
    private var spoken: (NSRange, NSTextRange)?
    private var lastLine: CGFloat?
    init(_ item: PassageText) { self.item = item }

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
      guard range != spoken?.0, let layout = view.textLayoutManager else { return }
      if let spoken {
        layout.removeRenderingAttribute(.backgroundColor, for: spoken.1)
        self.spoken = nil
      }
      guard let range, range.length > 0, Range(range, in: item.line) != nil,
        let content = layout.textContentManager,
        let start = content.location(content.documentRange.location, offsetBy: range.location),
        let end = content.location(start, offsetBy: range.length),
        let textRange = NSTextRange(location: start, end: end)
      else { return }
      layout.addRenderingAttribute(
        .backgroundColor, value: UIColor(DeskColor.ink).withAlphaComponent(0.19), for: textRange)
      spoken = (range, textRange)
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
        KeyBoard.shared.scheduleClaimTopmost()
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
