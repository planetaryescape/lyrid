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
    EffectViewRegistry.registerIfNeeded()
    dependencyProvider = RCTAppDependencyProvider()
    let factory = RCTReactNativeFactory(delegate: self)
    self.factory = factory
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    factory.startReactNative(
      withModuleName: "LyridEffect",
      in: window,
      initialProperties: [
        "telemetry": ProcessInfo.processInfo.environment["LYRID_EFFECT_TELEMETRY"] == "1"
      ],
      connectionOptions: connectionOptions
    )
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    RCTLinkingManager.scene(scene, openURLContexts: URLContexts)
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
