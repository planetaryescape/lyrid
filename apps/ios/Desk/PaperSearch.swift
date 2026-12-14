import SwiftUI

extension View {
  func searching(_ text: Binding<String>, prompt: String) -> some View {
    searchable(
      text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt
    )
    .background { SearchInk(prompt: prompt, text: text.wrappedValue).accessibilityHidden(true) }
  }

  func searching(
    _ text: Binding<String>, prompt: String, focus: FocusState<Bool>.Binding
  ) -> some View {
    searching(text, prompt: prompt).searchFocused(focus)
      .onSubmit(of: .search) { focus.wrappedValue = false }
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
      navigationController?.navigationBar.sizeToFit()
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
