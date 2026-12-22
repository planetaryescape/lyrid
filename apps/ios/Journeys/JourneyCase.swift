import XCTest

@MainActor class JourneyCase: XCTestCase {
  let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = false
  }

  let mode = ProcessInfo.processInfo.environment
  private(set) var issues = [String]()

  override func tearDown() async throws {
    guard !issues.isEmpty else { return }
    let list = XCTAttachment(string: issues.joined(separator: "\n"))
    list.name = "audit-" + name.filter(\.isLetter)
    list.lifetime = .keepAlways
    add(list)
  }

  func start(
    theme chosen: String = "paper", signedIn: Bool = true, scene: String? = nil,
    broken: Bool = false, failing: String? = nil, arrival: URL? = nil,
    automatic: Bool = false
  ) throws {
    let theme = automatic ? "auto" : mode["JOURNEY_THEME"] ?? chosen
    let replies = try XCTUnwrap(
      Bundle(for: JourneyCase.self).url(forResource: "account", withExtension: "json"))
    app.launchEnvironment = ["MARGINALIA_REHEARSAL": replies.path, "MARGINALIA_THEME": theme]
    app.launchEnvironment["MARGINALIA_SCENE"] = scene
    app.launchEnvironment["MARGINALIA_FAILING"] = failing
    app.launchEnvironment["MARGINALIA_ARRIVAL"] = arrival?.absoluteString
    if broken { app.launchEnvironment["MARGINALIA_BROKEN"] = "1" }
    if !signedIn { app.launchEnvironment["MARGINALIA_SIGNED_OUT"] = "1" }
    if let size = mode["JOURNEY_TEXT"] {
      app.launchArguments = ["-UIPreferredContentSizeCategoryName", size]
    }
    app.launch()
    XCTAssertTrue(app.staticTexts["How much time do you have?"].waitForExistence(timeout: 20))
  }

  @discardableResult func see(
    _ label: String, _ wait: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line
  ) -> XCUIElement {
    let found = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", label, label)
    ).firstMatch
    XCTAssertTrue(
      found.waitForExistence(timeout: wait), "\(label) is missing", file: file, line: line)
    return found
  }

  private func scroll(down: Bool) {
    guard XCUIDevice.shared.orientation.isLandscape else {
      if down { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
      return
    }
    let ends = [0.65, 0.35].map { app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: $0)) }
    ends[down ? 0 : 1].press(forDuration: 0.05, thenDragTo: ends[down ? 1 : 0])
  }

  private func reveal(_ element: XCUIElement, down: Bool, limit: Int) {
    for _ in 0..<limit {
      if element.exists && element.isHittable { return }
      scroll(down: down)
    }
  }

  func reach(_ label: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
    let bar = app.navigationBars.buttons[label]
    if bar.exists && bar.isHittable { return bar }
    let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", label))
      .firstMatch
    _ = button.waitForExistence(timeout: 6)
    reveal(button, down: true, limit: 12)
    reveal(button, down: false, limit: 16)
    XCTAssertTrue(
      button.wait(for: \.isHittable, toEqual: true, timeout: 4), "\(label) can’t be reached",
      file: file, line: line)
    return button
  }

  func write(
    _ words: String, in label: String, file: StaticString = #filePath, line: UInt = #line
  ) {
    let field = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@ OR placeholderValue == %@", label, label)
    ).matching(NSPredicate(format: "elementType IN %@", Self.fields)).firstMatch
    _ = field.waitForExistence(timeout: 6)
    for _ in 0..<8 {
      if field.exists { break }
      app.swipeUp(velocity: .slow)
    }
    XCTAssertTrue(
      field.waitForExistence(timeout: 9), "\(label) is missing", file: file, line: line)
    let end = app.frame.maxY - 60
    for _ in 0..<8 {
      if field.isHittable && field.frame.maxY <= end { break }
      app.swipeUp(velocity: .slow)
    }
    field.tap()
    field.typeText(words)
  }

  private static let fields = [XCUIElement.ElementType.textField, .textView, .searchField].map(
    \.rawValue)

  func tap(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
    reach(label, file: file, line: line).tap()
    XCTAssertEqual(app.state, .runningForeground, "\(label) left the app", file: file, line: line)
  }

  func tab(_ label: String) {
    let bar = app.tabBars.buttons[label]
    (bar.exists ? bar : app.buttons[label].firstMatch).tap()
  }

  func passage(_ words: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
    let found = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", words, words)
    ).firstMatch
    _ = found.waitForExistence(timeout: 4)
    reveal(found, down: false, limit: 30)
    reveal(found, down: true, limit: 30)
    XCTAssertTrue(
      found.exists && found.isHittable, "\(words) can’t be reached", file: file, line: line)
    return found
  }

  func tapPassage(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
    let paragraph = passage(words, file: file, line: line)
    let window = app.frame
    let visible = paragraph.frame.intersection(window)
    let bar = app.navigationBars.firstMatch
    let top = bar.exists ? max(visible.minY, bar.frame.maxY) : visible.minY
    guard !visible.isEmpty, top < visible.maxY else {
      XCTFail("\(words) is outside the visible page", file: file, line: line)
      return
    }
    let offset = CGVector(
      dx: visible.midX - window.minX, dy: (top + visible.maxY) / 2 - window.minY)
    app.coordinate(withNormalizedOffset: .zero).withOffset(offset).tap()
  }

  func option(_ label: String, tapping: Bool = true) {
    app.navigationBars.buttons["Article options"].tap()
    let short = label.replacingOccurrences(of: "Open original", with: "Original")
    let item = app.collectionViews.buttons.matching(
      NSPredicate(format: "label IN %@", [label, short])
    ).firstMatch
    if app.navigationBars["Article options"].exists {
      reveal(item, down: true, limit: 8)
    } else if !item.wait(for: \.isHittable, toEqual: true, timeout: 3) {
      app.collectionViews.firstMatch.swipeUp()
    }
    XCTAssertTrue(
      item.wait(for: \.isHittable, toEqual: true, timeout: 6), "\(label) can’t be reached")
    picture("menu \(label)")
    guard tapping else { return }
    item.tap()
    XCTAssertEqual(app.state, .runningForeground, "\(label) left the app")
  }

  func settled(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
    let working = app.activityIndicators.firstMatch
    _ = working.waitForNonExistence(timeout: 10)
    picture(name)
    if mode["JOURNEY_AUDIT"] != nil { audit(name) }
    let trouble = app.staticTexts.matching(
      NSPredicate(
        format:
          "label BEGINSWITH %@ OR label CONTAINS %@ OR label CONTAINS %@ OR label CONTAINS %@",
        "Couldn’t", "try again", "Try again", "could not"))
    let words = trouble.allElementsBoundByIndex.map(\.label)
    XCTAssertEqual(words, [], "\(name) shows a problem", file: file, line: line)
    XCTAssertEqual(app.state, .runningForeground, file: file, line: line)
  }

  func fillsTheScreen(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(
      app.scrollViews.firstMatch.frame.width, app.frame.width, accuracy: 1,
      "\(name) leaves strips at its sides", file: file, line: line)
  }

  func recovers(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(
      app.activityIndicators.firstMatch.waitForNonExistence(timeout: 15),
      "\(name) waits forever", file: file, line: line)
    picture("broken-" + name)
    let ways = app.buttons.matching(
      NSPredicate(
        format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@", "retry",
        "try", "reload"))
    for _ in 0..<8 where !ways.firstMatch.exists { app.swipeUp(velocity: .slow) }
    for _ in 0..<8 where !ways.firstMatch.exists { app.swipeDown(velocity: .slow) }
    XCTAssertTrue(
      ways.firstMatch.exists, "\(name) has no way to try again", file: file, line: line)
  }

  private func audit(_ name: String) {
    let wide = UIDevice.current.userInterfaceIdiom == .pad
    let kinds =
      wide ? XCUIAccessibilityAuditType.all.subtracting([.dynamicType, .textClipped]) : .all
    try? app.performAccessibilityAudit(for: kinds) { issue in
      let element = issue.element.map { "\($0.elementType.rawValue) “\($0.label)” \($0.frame)" }
      self.issues.append(
        "\(name) | \(issue.auditType.rawValue) | \(issue.compactDescription) | \(element ?? "no element")"
      )
      return true
    }
  }

  func read() {
    tap("20 minutes")
    tap("Read now")
    XCTAssertTrue(app.navigationBars.buttons["Reading style"].waitForExistence(timeout: 12))
  }

  func closeNotes(file: StaticString = #filePath, line: UInt = #line) {
    let pane = app.descendants(matching: .any)["notes-pane"].firstMatch
    if pane.waitForExistence(timeout: 3) {
      let shut = pane.buttons["Close notes"].firstMatch
      if shut.exists {
        shut.tap()
      } else {
        app.typeKey("n", modifierFlags: [])
      }
      XCTAssertTrue(
        pane.waitForNonExistence(timeout: 4), "The notes stayed open", file: file, line: line)
      return
    }
    let sheet = app.navigationBars["Notes"]
    if sheet.exists {
      sheet.buttons["Done"].tap()
      XCTAssertTrue(
        sheet.waitForNonExistence(timeout: 4), "The notes stayed open", file: file, line: line)
      return
    }
    app.typeKey("n", modifierFlags: [])
  }

  func back() { app.navigationBars.buttons.element(boundBy: 0).tap() }

  func account(_ label: String) {
    tab("Desk")
    app.navigationBars.buttons["Account"].tap()
    tap(label)
  }

  var question: XCUIElement { app.descendants(matching: .any)["question"].firstMatch }

  func answer(_ choice: String, file: StaticString = #filePath, line: UInt = #line) {
    let button = question.buttons[choice]
    XCTAssertTrue(
      button.waitForExistence(timeout: 6), "\(choice) isn’t offered", file: file, line: line)
    button.tap()
    XCTAssertTrue(
      question.waitForNonExistence(timeout: 6), "\(choice) left the question up", file: file,
      line: line)
  }

  func picture(_ name: String, _ screen: XCUIScreenshot? = nil) {
    let shot = XCTAttachment(screenshot: screen ?? XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
}
