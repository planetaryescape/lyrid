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
    EffectUI.register(LyridButtons.viewName, props: LyridButtons.registeredProps) { context in
      LyridButtons(context: context)
    }
    EffectUI.register(LyridTabBar.viewName, props: LyridTabBar.registeredProps) { context in
      LyridTabBar(context: context)
    }
    EffectUI.register(LyridSlider.viewName, props: LyridSlider.registeredProps) { context in
      LyridSlider(context: context)
    }
    EffectUI.register(LyridSheet.viewName, props: LyridSheet.registeredProps) { context in
      LyridSheet(context: context)
    }
  }
}
