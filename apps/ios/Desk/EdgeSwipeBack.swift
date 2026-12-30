import SwiftUI
import UIKit

/// Adds an interactive left-edge swipe-back gesture matching iOS's native UINavigationController
/// pop gesture for modal full-screen Reader presentations on iPhone.
struct EdgeSwipeBackModifier: ViewModifier {
  let enabled: Bool
  let dismiss: () -> Void
  @State private var dragOffset: CGFloat = 0
  @State private var containerWidth: CGFloat = 390
  @State private var dismissing = false

  static func shouldDismiss(translationX: CGFloat, velocityX: CGFloat, width: CGFloat) -> Bool {
    guard width > 0 else { return false }
    return translationX > width * 0.32 || (translationX > 24 && velocityX > 500)
  }

  func body(content: Content) -> some View {
    let progress = containerWidth > 0 ? min(1, max(0, dragOffset / containerWidth)) : 0
    let active = dragOffset > 0
    ZStack {
      if active {
        Color.black.opacity(0.28 * (1 - progress))
          .ignoresSafeArea()
          .allowsHitTesting(false)
      }
      content
        .background {
          if active {
            Rectangle()
              .fill(DeskColor.page)
              .shadow(color: .black.opacity(0.22 * (1 - progress)), radius: 14, x: -4, y: 0)
              .ignoresSafeArea()
              .allowsHitTesting(false)
          }
        }
        .offset(x: dragOffset)
        .onGeometryChange(for: CGFloat.self) { max(1, $0.size.width) } action: {
          containerWidth = $0
        }
        .background {
          EdgeSwipeInstaller(
            enabled: enabled && !dismissing,
            onChanged: { dx in
              dragOffset = max(0, dx)
            },
            onEnded: { dx, vx in
              if Self.shouldDismiss(translationX: dx, velocityX: vx, width: containerWidth) {
                dismissing = true
                withAnimation(.easeOut(duration: 0.18)) {
                  dragOffset = containerWidth
                }
                Task { @MainActor in
                  try? await Task.sleep(for: .milliseconds(170))
                  dismiss()
                  dragOffset = 0
                  dismissing = false
                }
              } else {
                withAnimation(.interactiveSpring(response: 0.28, dampingFraction: 0.88)) {
                  dragOffset = 0
                }
              }
            })
        }
    }
  }
}

extension View {
  func edgeSwipeBack(enabled: Bool, dismiss: @escaping () -> Void) -> some View {
    modifier(EdgeSwipeBackModifier(enabled: enabled, dismiss: dismiss))
  }
}

private struct EdgeSwipeInstaller: UIViewRepresentable {
  let enabled: Bool
  let onChanged: (CGFloat) -> Void
  let onEnded: (CGFloat, CGFloat) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> AnchorView {
    let view = AnchorView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.onMoveToWindow = { [weak coordinator = context.coordinator] host in
      coordinator?.attach(to: host)
    }
    return view
  }

  func updateUIView(_ uiView: AnchorView, context: Context) {
    context.coordinator.parent = self
    context.coordinator.gesture?.isEnabled = enabled
  }

  static func dismantleUIView(_ uiView: AnchorView, coordinator: Coordinator) {
    coordinator.detach()
  }

  final class AnchorView: UIView {
    var onMoveToWindow: ((UIView?) -> Void)?
    override func didMoveToWindow() {
      super.didMoveToWindow()
      onMoveToWindow?(window != nil ? findHostView() : nil)
    }

    private func findHostView() -> UIView? {
      var responder: UIResponder? = next
      var topController: UIViewController?
      while let current = responder {
        if let vc = current as? UIViewController {
          topController = vc
          if vc.presentingViewController != nil { break }
        }
        responder = current.next
      }
      return topController?.view ?? superview
    }
  }

  @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    private static let edgeWidth: CGFloat = 36
    var parent: EdgeSwipeInstaller
    weak var hostView: UIView?
    var gesture: UIPanGestureRecognizer?

    init(_ parent: EdgeSwipeInstaller) {
      self.parent = parent
    }

    func attach(to view: UIView?) {
      if hostView === view, gesture != nil {
        gesture?.isEnabled = parent.enabled
        return
      }
      detach()
      guard let view else { return }
      // Use a left-edge gated UIPanGestureRecognizer rather than UIScreenEdgePanGestureRecognizer
      // so it does not conflict with NavigationStack's internal edge-pop recognizer inside a
      // fullScreenCover.
      let pan = UIPanGestureRecognizer(target: self, action: #selector(handle(_:)))
      pan.maximumNumberOfTouches = 1
      pan.delegate = self
      pan.isEnabled = parent.enabled
      view.addGestureRecognizer(pan)
      hostView = view
      gesture = pan
    }

    func detach() {
      if let gesture, let hostView {
        hostView.removeGestureRecognizer(gesture)
      }
      gesture = nil
      hostView = nil
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      guard parent.enabled, let pan = gestureRecognizer as? UIPanGestureRecognizer,
        let view = pan.view
      else { return false }
      let originX = pan.location(in: view).x - pan.translation(in: view).x
      guard originX <= Self.edgeWidth else { return false }
      let velocity = pan.velocity(in: view)
      return velocity.x > 0 && abs(velocity.x) > abs(velocity.y)
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
      false
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
      // Edge swipe takes priority over vertical scrolling and inner edge-pop recognizers when
      // initiated from the left screen edge.
      otherGestureRecognizer.view is UIScrollView
        || otherGestureRecognizer is UIScreenEdgePanGestureRecognizer
    }

    @objc private func handle(_ pan: UIPanGestureRecognizer) {
      guard let view = pan.view else { return }
      let dx = pan.translation(in: view).x
      let vx = pan.velocity(in: view).x
      switch pan.state {
      case .began, .changed:
        parent.onChanged(dx)
      case .ended:
        parent.onEnded(dx, vx)
      case .cancelled, .failed:
        parent.onEnded(0, 0)
      default:
        break
      }
    }
  }
}
