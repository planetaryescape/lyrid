import SwiftUI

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
    return uiView.sizeThatFits(CGSize(width: room, height: CGFloat.greatestFiniteMagnitude))
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let previous = context.coordinator.item
    context.coordinator.item = self
    guard view.attributedText.length == 0 || !previous.same(as: self) else { return }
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
    init(_ item: PassageText) { self.item = item }
    @objc func tapped(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view as? UITextView, view.selectedRange.length == 0,
        !onLink(tap.location(in: view), in: view)
      else { return }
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

    func textView(
      _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      guard let part = Range(range, in: item.line), !part.isEmpty else { return nil }
      let selection = String(item.line[part])
      guard !selection.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      var actions = [UIMenuElement]()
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
          UIAction(title: "Define", image: UIImage(systemName: "character.book.closed")) {
            [weak self] _ in self?.item.define(range)
          })
      }
      actions.append(
        UIAction(title: "Ask", image: UIImage(systemName: "text.bubble")) { [weak self] _ in
          self?.item.ask(range)
        })
      if !item.extending {
        actions.append(
          UIAction(
            title: "Extend to another paragraph", image: UIImage(systemName: "arrow.up.and.down")
          ) { [weak self, weak textView] _ in
            textView?.selectedRange = NSRange(location: 0, length: 0)
            self?.item.extend(range)
          })
      }
      return UIMenu(children: actions + suggestedActions)
    }
  }
}

struct PassageMarks: View {
  @Binding var story: Story
  let index: Int
  @Environment(Library.self) private var library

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
              Label(
                stroke.kind.capitalized,
                systemImage: stroke.kind == "highlight" ? "highlighter" : "underline")
              Circle().fill(Color(uiColor: PassageInk.tint(stroke.color).withAlphaComponent(1)))
                .frame(width: 12, height: 12)
            }
            Spacer()
            Button("Remove", role: .destructive) {
              story.ink?[stroke.id] = nil
              library.save()
            }.accessibilityLabel("Remove " + stroke.kind)
          }.buttonStyle(.borderless)
        }
      }
    }
  }
}
