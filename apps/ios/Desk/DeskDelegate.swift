import UIKit

final class DeskDelegate: NSObject, UIApplicationDelegate {
  func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
    ReaderDiagnostics.shared.recordMemoryWarning()
    PassageTextPool.shared.drain()
    Task { await OfflineModels.shared.releaseMemory(underPressure: true) }
  }

  func application(
    _ application: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    if let item = options.shortcutItem { _ = DeskScene.take(item) }
    let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
    configuration.delegateClass = DeskScene.self
    return configuration
  }
}

final class DeskScene: NSObject, UIWindowSceneDelegate {
  func windowScene(
    _ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(Self.take(item))
  }

  static func take(_ item: UIApplicationShortcutItem) -> Bool {
    guard let url = URL(string: item.type), let errand = DeskErrand(url) else { return false }
    DeskDoor.shared.errand = errand
    return true
  }
}
