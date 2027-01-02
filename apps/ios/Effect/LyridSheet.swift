import EffectUINative
import UIKit

@MainActor
final class LyridSheet: UIView, EffectUIHostedView {
  static let viewName = "LyridSheet"
  static let registeredProps = ["size"]

  private var half = true

  init(context: EffectUIContext) {
    super.init(frame: .zero)
    isUserInteractionEnabled = false
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var intrinsicContentSize: CGSize { .zero }

  func update(_ changed: [String: Any]) {
    if let size = changed["size"] as? String { half = size == "half" }
    configure()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    configure()
    DispatchQueue.main.async { [weak self] in self?.configure() }
  }

  private func configure() {
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let controller = next as? UIViewController,
        let sheet = controller.sheetPresentationController
      {
        sheet.detents = half ? [.medium(), .large()] : [.large()]
        sheet.prefersGrabberVisible = true
        return
      }
      responder = next
    }
  }
}
