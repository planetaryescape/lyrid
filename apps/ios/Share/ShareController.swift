import UIKit
import UniformTypeIdentifiers

final class ShareController: UIViewController {
  private var started = false

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    view.backgroundColor = .systemBackground
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    let providers = items.flatMap { $0.attachments ?? [] }
    for type in [UTType.url, .plainText] {
      guard
        let provider = providers.first(where: {
          $0.hasItemConformingToTypeIdentifier(type.identifier)
        })
      else { continue }
      provider.loadItem(forTypeIdentifier: type.identifier) { item, _ in
        let url =
          item as? URL
          ?? (item as? String).flatMap { text in
            text.split(whereSeparator: \.isWhitespace).compactMap { URL(string: String($0)) }.first(
              where: \.isArticle)
          }
        DispatchQueue.main.async { self.confirm(url) }
      }
      return
    }
    confirm(nil)
  }

  private func confirm(_ url: URL?) {
    let valid = url?.isArticle == true
    let alert = UIAlertController(
      title: valid ? "Save to Marginalia?" : "Share a web link",
      message: valid
        ? (url?.absoluteString ?? "") + "\n\nOpen Marginalia while online to download the text."
        : "This selection has no article link.",
      preferredStyle: .alert)
    if let url, valid {
      alert.addAction(
        UIAlertAction(title: "Save for later", style: .default) { _ in
          do {
            try Inbox.save(url)
            self.extensionContext?.completeRequest(returningItems: nil)
          } catch { self.extensionContext?.cancelRequest(withError: error) }
        })
    }
    alert.addAction(
      UIAlertAction(title: "Cancel", style: .cancel) { _ in
        self.extensionContext?.completeRequest(returningItems: nil)
      })
    present(alert, animated: true)
  }
}
