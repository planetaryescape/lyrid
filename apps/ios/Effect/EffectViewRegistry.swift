import EffectUINative

/// Registers app-owned Effect UI hosted native views once before React Native starts.
@MainActor
public enum EffectViewRegistry {
  private static var isRegistered = false

  public static func registerIfNeeded() {
    guard !isRegistered else { return }
    isRegistered = true
    EffectUI.register(
      LyridParagraphView.viewName,
      props: LyridParagraphView.registeredProps
    ) { context in
      LyridParagraphView(context: context)
    }
  }
}
