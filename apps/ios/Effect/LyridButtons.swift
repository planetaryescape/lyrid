import EffectUINative
import UIKit

func lyridColor(_ value: Any?) -> UIColor {
  let pair = value as? [String: Any]
  let shade = { (key: String) -> UIColor in
    let text = (pair?[key] as? String ?? "").dropFirst()
    guard let hex = UInt32(text, radix: 16) else { return .label }
    return UIColor(
      red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
  }
  return UIColor { $0.userInterfaceStyle == .dark ? shade("dark") : shade("light") }
}

@MainActor
enum LyridButtonsLayout {
  static func content(
    props: [String: Any], emit: @escaping (String, String) -> Void
  ) -> UIView {
    let items = props["items"] as? [[String: Any]] ?? []
    let look = props["look"] as? String
    if look == "text" { return textMenu(props: props, items: items, emit: emit) }
    return look == "plain" ? row(props: props, items: items, emit: emit)
      : glass(props: props, items: items, emit: emit)
  }

  static func size(props: [String: Any]) -> CGSize {
    let view = content(props: props, emit: { _, _ in })
    let size = view.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
    return CGSize(width: size.width, height: max(44, size.height))
  }

  private static func glass(
    props: [String: Any], items: [[String: Any]], emit: @escaping (String, String) -> Void
  ) -> UIView {
    let effect = UIGlassEffect()
    effect.isInteractive = true
    let capsule = UIVisualEffectView(effect: effect)
    capsule.cornerConfiguration = .capsule()
    let stack = row(props: props, items: items, emit: emit)
    stack.translatesAutoresizingMaskIntoConstraints = false
    capsule.contentView.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: capsule.contentView.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: capsule.contentView.trailingAnchor),
      stack.topAnchor.constraint(equalTo: capsule.contentView.topAnchor),
      stack.bottomAnchor.constraint(equalTo: capsule.contentView.bottomAnchor),
    ])
    return capsule
  }

  private static func row(
    props: [String: Any], items: [[String: Any]], emit: @escaping (String, String) -> Void
  ) -> UIStackView {
    return UIStackView(arrangedSubviews: items.map { item in
      var configuration = UIButton.Configuration.plain()
      configuration.baseForegroundColor = lyridColor(props["ink"])
      let symbol = item["symbol"] as? String
      configuration.image = symbol.flatMap { UIImage(systemName: $0) }
      configuration.preferredSymbolConfigurationForImage = .init(pointSize: 18, weight: .medium)
      configuration.title = symbol == nil ? item["title"] as? String : nil
      if symbol != nil { configuration.contentInsets = .zero }
      let button = make(item, configuration, emit: emit)
      button.heightAnchor.constraint(equalToConstant: 45).isActive = true
      if items.count > 1 {
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
      } else if symbol != nil {
        button.widthAnchor.constraint(equalToConstant: 45).isActive = true
      } else {
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      }
      return button
    })
  }

  private static func textMenu(
    props: [String: Any], items: [[String: Any]], emit: @escaping (String, String) -> Void
  ) -> UIView {
    guard let item = items.first else { return UIView() }
    let prefix = props["prefix"] as? String
    let font = UIFont.preferredFont(forTextStyle: prefix == nil ? .body : .subheadline)
    let shade = lyridColor(props[prefix == nil ? "ink" : "soft"])
    let chevron = lyridColor(props[prefix == nil ? "ink" : "muted"])
    let title = NSMutableAttributedString()
    if let prefix {
      title.append(NSAttributedString(
        string: prefix + " ",
        attributes: [.font: font, .foregroundColor: lyridColor(props["muted"])]))
    }
    title.append(NSAttributedString(
      string: item["title"] as? String ?? "",
      attributes: [.font: font, .foregroundColor: shade]))
    var configuration = UIButton.Configuration.plain()
    configuration.attributedTitle = AttributedString(title)
    configuration.image = UIImage(
      systemName: "chevron.up.chevron.down",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: prefix == nil ? 11 : 9, weight: .medium))
    configuration.imagePlacement = .trailing
    configuration.imagePadding = 6
    configuration.contentInsets = .zero
    configuration.baseForegroundColor = chevron
    let button = make(item, configuration, emit: emit)
    button.contentHorizontalAlignment = .leading
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    return button
  }

  private static func make(
    _ item: [String: Any], _ configuration: UIButton.Configuration,
    emit: @escaping (String, String) -> Void
  ) -> UIButton {
    let id = item["id"] as? String ?? ""
    let button = UIButton(configuration: configuration)
    button.accessibilityLabel = item["label"] as? String
    button.accessibilityIdentifier = id
    button.isEnabled = item["disabled"] as? Bool != true
    if let sections = item["menu"] as? [[String: Any]] {
      button.menu = menu(sections, emit: emit)
      button.showsMenuAsPrimaryAction = true
      button.preferredMenuElementOrder = .fixed
    } else {
      button.addAction(
        UIAction { _ in emit("activate", id) }, for: .primaryActionTriggered)
    }
    return button
  }

  private static func menu(
    _ sections: [[String: Any]], emit: @escaping (String, String) -> Void
  ) -> UIMenu {
    UIMenu(children: self.sections(sections, emit: emit))
  }

  private static func sections(
    _ sections: [[String: Any]], emit: @escaping (String, String) -> Void
  ) -> [UIMenu] {
    sections.map { section in
      let group = UIMenu(
        title: section["title"] as? String ?? "", options: .displayInline,
        children: (section["items"] as? [[String: Any]] ?? []).map {
          element($0, emit: emit)
        })
      switch section["size"] as? String {
      case "small": group.preferredElementSize = .small
      case "medium": group.preferredElementSize = .medium
      default: break
      }
      return group
    }
  }

  private static func element(
    _ item: [String: Any], emit: @escaping (String, String) -> Void
  ) -> UIMenuElement {
    let id = item["id"] as? String ?? ""
    let title = item["title"] as? String ?? ""
    let image = (item["symbol"] as? String).flatMap { UIImage(systemName: $0) }
    if let nested = item["menu"] as? [[String: Any]], item["disabled"] as? Bool != true {
      return UIMenu(title: title, image: image, children: sections(nested, emit: emit))
    }
    var attributes: UIMenuElement.Attributes = []
    if item["destructive"] as? Bool == true { attributes.insert(.destructive) }
    if item["disabled"] as? Bool == true { attributes.insert(.disabled) }
    return UIAction(
      title: title, image: image, attributes: attributes,
      state: item["checked"] as? Bool == true ? .on : .off
    ) { _ in emit("select", id) }
  }
}

@MainActor
final class LyridButtons: UIView, EffectUIHostedView {
  static let viewName = "LyridButtons"
  static let registeredProps = ["items", "look", "prefix", "ink", "soft", "muted"]

  private let context: EffectUIContext
  private var props: [String: Any] = [:]
  private var content: UIView?

  init(context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
      (view: LyridButtons, _: UITraitCollection) in view.update([:])
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var intrinsicContentSize: CGSize {
    guard let size = content?.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize) else {
      return .zero
    }
    return CGSize(width: size.width, height: max(44, size.height))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    content?.frame = bounds
  }

  func update(_ changed: [String: Any]) {
    for (key, value) in changed { props[key] = value is NSNull ? nil : value }
    content?.removeFromSuperview()
    let next = LyridButtonsLayout.content(props: props) { [context] name, id in
      context.emit(name, ["id": id])
    }
    content = next
    addSubview(next)
    invalidateIntrinsicContentSize()
    setNeedsLayout()
  }
}

@objc(LyridMeasureSwift)
@MainActor
public final class LyridMeasureSwift: NSObject {
  @objc public static func buttonSize(request: [String: Any]) -> CGSize {
    LyridButtonsLayout.size(props: request)
  }
}
