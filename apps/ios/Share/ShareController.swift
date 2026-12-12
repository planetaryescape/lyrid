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
    if let pdf = providers.first(where: {
      $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
    }) {
      offerPDF(pdf)
      return
    }
    Task {
      var failed = false
      for type in [UTType.url, .plainText] {
        for provider in providers where provider.hasItemConformingToTypeIdentifier(type.identifier)
        {
          do {
            let item = try await provider.loadItem(forTypeIdentifier: type.identifier, options: nil)
            if let link = item as? URL, link.isArticle {
              confirm(link)
              return
            }
            if let text = item as? String {
              let detector = try NSDataDetector(
                types: NSTextCheckingResult.CheckingType.link.rawValue)
              if let url = detector.matches(in: text, range: NSRange(text.startIndex..., in: text))
                .compactMap(\.url).first(where: \.isArticle)
              {
                confirm(url)
                return
              }
            }
          } catch { failed = true }
        }
      }
      confirm(nil, failed: failed)
    }
  }

  private func confirm(_ url: URL?, failed: Bool = false) {
    let valid = url?.isArticle == true
    let alert = UIAlertController(
      title: valid ? "Save to Marginalia?" : "Share a web link",
      message: valid
        ? (url?.absoluteString ?? "") + "\n\nOpen Marginalia while online to download the text."
        : (failed
          ? "Couldn’t read this link. Try sharing again." : "This selection has no article link."),
      preferredStyle: .alert)
    if let url, valid {
      alert.addAction(
        UIAlertAction(title: "Save for later", style: .default) { _ in
          do {
            try Inbox.save(url)
            self.extensionContext?.completeRequest(returningItems: nil)
          } catch {
            let failure = UIAlertController(
              title: "Link wasn’t saved", message: error.localizedDescription,
              preferredStyle: .alert)
            failure.addAction(
              UIAlertAction(title: "OK", style: .default) { _ in
                self.extensionContext?.cancelRequest(withError: error)
              })
            self.dismiss(animated: true) { self.present(failure, animated: true) }
          }
        })
    }
    alert.addAction(
      UIAlertAction(title: "Cancel", style: .cancel) { _ in
        self.extensionContext?.completeRequest(returningItems: nil)
      })
    present(alert, animated: true)
  }
}
