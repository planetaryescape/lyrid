import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import UIKit

final class EffectSceneDelegate: RCTDefaultReactNativeFactoryDelegate, UIWindowSceneDelegate {
  var window: UIWindow?
  private var factory: RCTReactNativeFactory?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    for context in connectionOptions.urlContexts where context.url.isFileURL {
      LyridDocumentImport.accept(context.url)
    }
    if let item = connectionOptions.shortcutItem {
      LyridEntrypoints.acceptShortcut(item.type)
    }
    EffectViewRegistry.registerIfNeeded()
    dependencyProvider = RCTAppDependencyProvider()
    let factory = RCTReactNativeFactory(delegate: self)
    self.factory = factory
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    let theme = UserDefaults.standard.string(forKey: "deskTheme") ?? "auto"
    let pages: [String: UIColor] = [
      "paper": UIColor(red: 0xfa / 255.0, green: 0xf8 / 255.0, blue: 0xf5 / 255.0, alpha: 1),
      "sepia": UIColor(red: 0xf3 / 255.0, green: 0xea / 255.0, blue: 0xd8 / 255.0, alpha: 1),
      "snow": .white,
      "dusk": UIColor(red: 0x34 / 255.0, green: 0x30 / 255.0, blue: 0x2c / 255.0, alpha: 1),
      "night": UIColor(red: 0x20 / 255.0, green: 0x1d / 255.0, blue: 0x1b / 255.0, alpha: 1),
      "ink": UIColor(red: 0x0e / 255.0, green: 0x10 / 255.0, blue: 0x14 / 255.0, alpha: 1),
    ]
    let background = pages[theme] ?? .systemBackground
    window.backgroundColor = background
    switch theme {
    case "auto": window.overrideUserInterfaceStyle = .unspecified
    case "dusk", "night", "ink": window.overrideUserInterfaceStyle = .dark
    default: window.overrideUserInterfaceStyle = .light
    }
    factory.startReactNative(
      withModuleName: "LyridEffect",
      in: window,
      initialProperties: [
        "telemetry": ProcessInfo.processInfo.environment["LYRID_EFFECT_TELEMETRY"] == "1"
      ],
      connectionOptions: connectionOptions
    )
    window.rootViewController?.view.backgroundColor = background
    DispatchQueue.main.async { [weak window] in
      window?.rootViewController?.view.backgroundColor = background
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    var links: Set<UIOpenURLContext> = []
    for context in URLContexts {
      if context.url.isFileURL {
        LyridDocumentImport.accept(context.url)
      } else {
        links.insert(context)
      }
    }
    if !links.isEmpty {
      RCTLinkingManager.scene(scene, openURLContexts: links)
    }
  }

  func windowScene(
    _ windowScene: UIWindowScene,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    guard let url = URL(string: shortcutItem.type),
      url.scheme?.lowercased() == "lyrid-effect"
    else {
      completionHandler(false)
      return
    }
    LyridEntrypoints.acceptShortcut(shortcutItem.type)
    completionHandler(true)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.scene(scene, continue: userActivity)
  }

  override func bundleURL() -> URL? {
    #if DEBUG
      if ProcessInfo.processInfo.environment["LYRID_EFFECT_METRO"] == "1" {
        return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "src/main")
      }
    #endif
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
  }
}
