import EffectUINative
import UIKit

@MainActor
final class LyridTabBar: UIView, EffectUIHostedView, UITabBarDelegate {
  static let viewName = "LyridTabBar"
  static let registeredProps = ["items", "selected", "ink"]

  private let context: EffectUIContext
  private let bar = UITabBar()
  private var props: [String: Any] = [:]
  private var ids: [String] = []

  init(context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    bar.delegate = self
    addSubview(bar)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: 83)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = bounds
  }

  func update(_ changed: [String: Any]) {
    for (key, value) in changed { props[key] = value is NSNull ? nil : value }
    let items = props["items"] as? [[String: Any]] ?? []
    let next = items.map { $0["id"] as? String ?? "" }
    if next != ids {
      ids = next
      bar.items = items.enumerated().map { index, item in
        let entry = UITabBarItem(
          title: item["title"] as? String,
          image: (item["symbol"] as? String).flatMap {
            UIImage(systemName: "\($0).fill") ?? UIImage(systemName: $0)
          }, tag: index)
        entry.accessibilityIdentifier = "tab-\(item["title"] as? String ?? "")"
        return entry
      }
    }
    bar.tintColor = lyridColor(props["ink"])
    bar.selectedItem = ids.firstIndex(of: props["selected"] as? String ?? "").flatMap { bar.items?[$0] }
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard ids.indices.contains(item.tag) else { return }
    context.emit("select", ["id": ids[item.tag]])
  }
}
