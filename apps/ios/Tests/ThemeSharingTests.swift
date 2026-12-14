import XCTest

@testable import Marginalia

@MainActor final class ThemeSharingTests: XCTestCase {
  private var vault = DeskVault(key: "theme")

  override func setUp() async throws {
    vault = DeskVault(key: "theme", service: "test." + UUID().uuidString)
  }

  override func tearDown() async throws {
    SecItemDelete(
      [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: vault.service,
      ] as CFDictionary)
  }

  private func look() throws -> DeskLook {
    DeskLook(try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString)), vault: vault)
  }

  func testAnExtensionFollowsTheThemeChosenInTheApp() throws {
    let app = try look()
    let widget = try look()
    widget.follow()
    XCTAssertEqual(widget.theme, .auto)
    app.theme = .sepia
    XCTAssertTrue(try app.share())
    XCTAssertFalse(try app.share())
    widget.follow()
    XCTAssertEqual(widget.theme, .sepia)
    app.theme = .auto
    XCTAssertTrue(try app.share())
    widget.follow()
    XCTAssertEqual(widget.theme, .auto)
  }

  func testChangingTheThemeRedrawsTheWidgets() async throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let app = try look()
    var reloads = 0
    let entrance = DeskEntrance(
      library: Library(directory: directory), player: Narrator(), door: DeskDoor(),
      preferences: try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString)), look: app,
      reload: { reloads += 1 })
    entrance.dress()
    XCTAssertEqual(reloads, 1)
    for (count, theme) in [(2, DeskTheme.ink), (3, .paper)] {
      app.theme = theme
      for _ in 0..<100 where reloads < count { try await Task.sleep(for: .milliseconds(10)) }
      XCTAssertEqual(reloads, count)
      XCTAssertEqual(vault.read(), Data(theme.rawValue.utf8))
    }
  }
}
