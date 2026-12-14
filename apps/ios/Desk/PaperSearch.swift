import SwiftUI

extension View {
  func searching(
    _ text: Binding<String>, prompt: String, placement: SearchFieldPlacement = .automatic
  ) -> some View {
    searchable(text: text, placement: placement, prompt: prompt)
      .background { SearchInk(prompt: prompt, text: text.wrappedValue).accessibilityHidden(true) }
  }
}

private struct SearchInk: UIViewControllerRepresentable {
  let prompt: String
  let text: String

  func makeUIViewController(context: Context) -> Painter { Painter() }

  func updateUIViewController(_ painter: Painter, context: Context) {
    painter.prompt = prompt
    painter.paint()
  }

  final class Painter: UIViewController {
    var prompt = ""

    override func viewDidLoad() {
      super.viewDidLoad()
      view.isUserInteractionEnabled = false
    }

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      paint()
    }

    override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      paint()
    }

    func paint() {
      var above: UIViewController? = self
      while let here = above, here.navigationItem.searchController == nil { above = here.parent }
      guard let field = above?.navigationItem.searchController?.searchBar.searchTextField else {
        return
      }
      let muted = UIColor { UIColor(DeskColor.muted).resolvedColor(with: $0) }
      field.attributedPlaceholder = NSAttributedString(
        string: prompt, attributes: [.foregroundColor: muted])
      field.leftView?.tintColor = muted
      field.textColor = UIColor { UIColor(DeskColor.ink).resolvedColor(with: $0) }
    }
  }
}
