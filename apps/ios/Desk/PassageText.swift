import SwiftUI

struct PassageText: UIViewRepresentable {
  let line: String
  let size: CGFloat
  let serif: Bool
  let spacing: Double
  let justified: Bool
  let marks: [PassageInk]
  let openMargin: () -> Void
  let mark: (NSRange, String, String) -> Void
  let define: (NSRange) -> Void
  let ask: (NSRange) -> Void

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
    guard let width = proposal.width, width > 0 else { return nil }
    return uiView.sizeThatFits(CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let previous = context.coordinator.item
    context.coordinator.item = self
    guard
      view.attributedText.length == 0 || previous.line != line || previous.size != size
        || previous.spacing != spacing || previous.serif != serif || previous.justified != justified
        || previous.marks != marks
    else { return }
    let style = NSMutableParagraphStyle()
    style.lineSpacing = size * spacing
    style.alignment = justified ? .justified : .natural
    let font = UIFont.systemFont(ofSize: size)
    let type =
      serif
      ? UIFont(
        descriptor: font.fontDescriptor.withDesign(.serif) ?? font.fontDescriptor, size: size)
      : font
    let body = NSMutableAttributedString(
      string: line,
      attributes: [.font: type, .foregroundColor: UIColor.label, .paragraphStyle: style])
    for ink in marks {
      guard let range = ink.range(in: line) else { continue }
      let tint = PassageInk.tint(ink.color)
      if ink.kind == "highlight" {
        body.addAttribute(.backgroundColor, value: tint.withAlphaComponent(0.32), range: range)
      } else {
        body.addAttributes(
          [.underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: tint], range: range)
      }
    }
    view.attributedText = body
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
    var item: PassageText
    init(_ item: PassageText) { self.item = item }
    @objc func tapped(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view as? UITextView, view.selectedRange.length == 0 else { return }
      item.openMargin()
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
                PassageInk.tint(color), renderingMode: .alwaysOriginal)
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
      actions.append(
        UIAction(title: "Define", image: UIImage(systemName: "character.book.closed")) {
          [weak self] _ in self?.item.define(range)
        })
      actions.append(
        UIAction(title: "Ask", image: UIImage(systemName: "text.bubble")) { [weak self] _ in
          self?.item.ask(range)
        })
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
          Label("From Readwise", systemImage: "book").font(.footnote).foregroundStyle(.secondary)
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
              Circle().fill(Color(uiColor: PassageInk.tint(stroke.color))).frame(
                width: 12, height: 12)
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
