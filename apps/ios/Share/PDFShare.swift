import UIKit
import UniformTypeIdentifiers

extension ShareController {
  func offerPDF(_ provider: NSItemProvider) {
    let alert = UIAlertController(
      title: "Save PDF to Marginalia?",
      message: "Only the text will be saved on this device. Open Marginalia to read it offline.",
      preferredStyle: .alert)
    alert.addAction(
      UIAlertAction(title: "Save for later", style: .default) { _ in
        self.savePDF(provider)
      })
    alert.addAction(
      UIAlertAction(title: "Cancel", style: .cancel) { _ in
        self.extensionContext?.completeRequest(returningItems: nil)
      })
    present(alert, animated: true)
  }

  private func savePDF(_ provider: NSItemProvider) {
    let spinner = UIActivityIndicatorView(style: .large)
    spinner.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
    spinner.autoresizingMask = [
      .flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin,
    ]
    spinner.accessibilityLabel = "Saving PDF text"
    view.addSubview(spinner)
    spinner.startAnimating()
    let name = provider.suggestedName
    provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { url, error in
      let result = Result {
        if let error { throw error }
        guard let url else { throw PDFReadError.damaged }
        let text = try PDFText.read(url, name: name)
        try PDFInbox().save(text)
      }
      Task { @MainActor in
        spinner.stopAnimating()
        switch result {
        case .success:
          self.extensionContext?.completeRequest(returningItems: nil)
        case .failure(let error):
          let failure = UIAlertController(
            title: "PDF wasn’t saved", message: error.localizedDescription, preferredStyle: .alert)
          failure.addAction(
            UIAlertAction(title: "OK", style: .default) { _ in
              self.extensionContext?.cancelRequest(withError: error)
            })
          if let presented = self.presentedViewController {
            presented.dismiss(animated: false) { self.present(failure, animated: true) }
          } else {
            self.present(failure, animated: true)
          }
        }
      }
    }
  }
}
