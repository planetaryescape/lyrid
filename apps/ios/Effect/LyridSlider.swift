import EffectUINative
import UIKit

@MainActor
final class LyridSlider: UIView, EffectUIHostedView {
  static let viewName = "LyridSlider"
  static let registeredProps = ["value", "minimum", "maximum", "label", "valueText", "tint"]

  private let slider = UISlider()
  private let emit: (Int) -> Void
  private var last = 0

  init(context: EffectUIContext) {
    emit = { context.emit("change", ["value": $0]) }
    super.init(frame: .zero)
    slider.addTarget(self, action: #selector(moved), for: .valueChanged)
    addSubview(slider)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: 44)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    slider.frame = bounds
  }

  func update(_ changed: [String: Any]) {
    if let minimum = changed["minimum"] as? NSNumber { slider.minimumValue = minimum.floatValue }
    if let maximum = changed["maximum"] as? NSNumber { slider.maximumValue = maximum.floatValue }
    if let value = changed["value"] as? NSNumber {
      last = value.intValue
      slider.value = value.floatValue
    }
    if let label = changed["label"] as? String { slider.accessibilityLabel = label }
    if let text = changed["valueText"] as? String { slider.accessibilityValue = text }
    if let tint = changed["tint"] as? [String: Any],
      let light = UIColor(cssHex: tint["light"] as? String),
      let dark = UIColor(cssHex: tint["dark"] as? String)
    {
      slider.minimumTrackTintColor = UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    }
  }

  @objc private func moved() {
    let value = Int(slider.value.rounded())
    slider.value = Float(value)
    guard value != last else { return }
    last = value
    emit(value)
  }
}

private extension UIColor {
  convenience init?(cssHex: String?) {
    guard let cssHex, cssHex.hasPrefix("#"), let value = UInt32(cssHex.dropFirst(), radix: 16)
    else { return nil }
    self.init(
      red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
      blue: CGFloat(value & 0xFF) / 255, alpha: 1)
  }
}
