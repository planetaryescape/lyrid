import UIKit
import XCTest

@MainActor final class ReadingSessionTests: XCTestCase {
  private let app = XCUIApplication()

  private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(
      element.waitForExistence(timeout: 10), element.debugDescription, file: file, line: line)
    element.tap()
  }

  private func record(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private func openArticle(paragraphs custom: [String]? = nil) throws -> XCUIElement {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_READING_SESSION"] == "1")
    continueAfterFailure = false
    app.launchEnvironment["MARGINALIA_MUTED_PLAYBACK"] = "1"
    app.launch()
    tap(app.buttons["Add"].firstMatch)
    tap(app.buttons["Add link or text"].firstMatch)
    tap(app.buttons["Text"].firstMatch)
    let destination = app.descendants(matching: .any)["article.destination"].firstMatch
    if destination.exists {
      tap(destination)
      tap(app.buttons["This device only"].firstMatch)
      XCTAssertTrue(
        destination.label.contains("This device only")
          || destination.value as? String == "This device only",
        destination.debugDescription)
    }
    let title = "The Ferry at Dawn " + UUID().uuidString.prefix(5)
    let name = app.textFields["Title"]
    tap(name)
    name.typeText(title)
    let editor = app.textViews["Article text"].firstMatch
    tap(editor)
    let paragraphs =
      custom ?? [
        "Before dawn the harbour belongs to sound. A chain rubs on a bollard. Then a shutter lifts, and across the water, half a second later, another answers.",
        "He caught a bass. She played the bass. The fish was back in the water by the time the song ended.",
        "We counted 1,200 small crossings. At 2.50 each the cost was clear. What we could not put a price on was the value of knowing someone would be waiting on the other bank.",
        "Our map had room for a river but no way to show an echo. An echo tells you something about the distance to a wall. It also tells you that you are standing still long enough to listen.",
      ]
    editor.typeText(paragraphs.joined(separator: "\n\n"))
    tap(app.buttons["Save"].firstMatch)
    XCTAssertTrue(editor.waitForNonExistence(timeout: 8))
    tap(app.descendants(matching: .any)["Library"].firstMatch)
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    tap(row)
    XCTAssertTrue(app.buttons["Listen"].firstMatch.waitForExistence(timeout: 12))
    let map = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Article map for "))
      .firstMatch
    XCTAssertTrue(map.waitForExistence(timeout: 8))
    XCTAssertEqual(map.value as? String, "Paragraph 1 of \(paragraphs.count)")
    record("Opening the reader")
    return row
  }

  private func passage(starting words: String) -> XCUIElement {
    app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@ OR value BEGINSWITH %@", words, words)
    ).firstMatch
  }

  private func openPassage() throws -> XCUIElement {
    let row = try openArticle()
    let passage = self.passage(starting: "He caught")
    tap(passage)
    return row
  }

  func testAReaderCanSaveAnOfflineNoteAndReturnToIt() throws {
    let row = try openPassage()
    let note = app.descendants(matching: .any)["Write a margin note"].firstMatch
    tap(note)
    let sentence = "One spelling changes when the action changes."
    note.typeText(sentence)
    record("A margin note")
    tap(app.navigationBars["In the margin"].buttons["Done"].firstMatch)
    tap(app.navigationBars.buttons["Back"].firstMatch)
    app.terminate()
    app.launch()
    tap(app.descendants(matching: .any)["Library"].firstMatch)
    tap(row)
    XCTAssertTrue(app.buttons["Listen"].firstMatch.waitForExistence(timeout: 10))
    let saved = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", sentence, sentence)
    ).firstMatch
    XCTAssertTrue(saved.waitForExistence(timeout: 10))
    record("Reopening a note")
  }

  func testLargeTypeLeavesEveryReadingTimeReachable() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_READING_SESSION"] == "1")
    continueAfterFailure = false
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityLarge.rawValue,
    ]
    app.launch()
    let first = app.buttons["5 minutes"].firstMatch
    let last = app.buttons["30 minutes or more"].firstMatch
    XCTAssertTrue(last.waitForExistence(timeout: 10))
    for button in [
      first, app.buttons["10 minutes"].firstMatch, app.buttons["20 minutes"].firstMatch, last,
    ] {
      XCTAssertTrue(button.isHittable)
      XCTAssertLessThanOrEqual(button.frame.maxX, app.frame.maxX)
    }
    if app.frame.width < 460 { XCTAssertGreaterThan(last.frame.minY, first.frame.midY) }
    record("Reading times at large type")
  }

  func testComparingVoicesKeepsTheCurrentChoice() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_READING_SESSION"] == "1")
    continueAfterFailure = false
    app.launchArguments += ["-deviceVoiceID", ""]
    app.launch()
    tap(app.buttons["Account"].firstMatch)
    tap(app.buttons["Settings"].firstMatch)
    let chooser = app.buttons["listen.deviceVoice"].firstMatch
    XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    tap(app.buttons["Voices"].firstMatch)
    for _ in 0..<5 where !chooser.exists || !chooser.isHittable {
      app.swipeUp(velocity: .slow)
    }
    record("Device voice in Settings")
    tap(chooser)
    let automatic = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Automatic'"))
      .firstMatch
    XCTAssertTrue(automatic.waitForExistence(timeout: 10))
    XCTAssertTrue(automatic.isSelected)
    let sample = app.buttons.matching(
      NSPredicate(
        format: "identifier BEGINSWITH 'voice.preview.' AND identifier != 'voice.preview.'")
    ).firstMatch
    XCTAssertTrue(sample.waitForExistence(timeout: 10))
    XCTAssertTrue(app.searchFields.firstMatch.isHittable)
    record("Comparing installed voices")
    tap(sample)
    XCTAssertTrue(automatic.isSelected)
    tap(app.navigationBars.buttons.firstMatch)
    XCTAssertTrue(chooser.waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Preview device voice"].firstMatch.waitForExistence(timeout: 10))
    tap(chooser)
    XCTAssertTrue(automatic.waitForExistence(timeout: 10))
    XCTAssertTrue(automatic.isSelected)
  }

  func testBundledVoiceKeepsReadingInTheBackground() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_PLAYBACK_CHECK"] == "1")
    let paragraphs = (1...12).map {
      "Day \($0). We walked along the river and watched the ferry leave the quay."
    }
    _ = try openArticle(paragraphs: paragraphs)
    tap(app.buttons["Listen"].firstMatch)
    let status = app.buttons.matching(
      NSPredicate(format: "label CONTAINS '¶' AND label CONTAINS 'of 12' AND NOT label CONTAINS 'Preparing'")
    ).firstMatch
    XCTAssertTrue(status.waitForExistence(timeout: 25))
    let before = status.label
    record("Before leaving the reader")
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
    try await Task.sleep(for: .seconds(18))
    XCTAssertEqual(app.state, .runningBackground)
    app.activate()
    XCTAssertTrue(status.waitForExistence(timeout: 10))
    XCTAssertNotEqual(status.label, before)
    XCTAssertTrue(app.buttons["Pause"].firstMatch.exists)
    record("Reading continued in the background")
    tap(app.buttons["More listening options"].firstMatch)
    tap(app.buttons["Stop listening"].firstMatch)
  }

  func testFollowWorksWithinALongParagraphAndSeekingStaysPaused() async throws {
    let paragraph = String(
      repeating: "Along the bank, a sandpiper picks its way between the stones. ", count: 17)
    _ = try openArticle(paragraphs: [paragraph, "The river grows quiet again."])
    let next = passage(starting: "The river grows")
    XCTAssertFalse(next.isHittable)
    tap(app.buttons["Listen"].firstMatch)
    let pause = app.buttons["Pause"].firstMatch
    XCTAssertTrue(pause.waitForExistence(timeout: 10))
    let deadline = ContinuousClock.now.advanced(by: .seconds(105))
    while !next.isHittable && pause.exists && ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(600))
    }
    XCTAssertTrue(next.isHittable)
    XCTAssertTrue(pause.exists)
    record("Following a long paragraph")
    tap(pause)
    tap(app.buttons["Next paragraph"].firstMatch)
    XCTAssertTrue(app.buttons["Play"].firstMatch.waitForExistence(timeout: 5))
    record("Moving while paused")
    tap(app.buttons["More listening options"].firstMatch)
    tap(app.buttons["Stop listening"].firstMatch)
  }

  func testSelectingAWordInTheMarginOpensTheReadersDictionary() throws {
    app.launchArguments += ["-deskTheme", "ink", "-scale", "1"]
    _ = try openPassage()
    let passage = app.textViews["margin.passage"].firstMatch
    XCTAssertTrue(passage.waitForExistence(timeout: 10))
    let font = UIFont(
      descriptor: try XCTUnwrap(UIFont.systemFont(ofSize: 20).fontDescriptor.withDesign(.serif)),
      size: 20)
    let x = ("He caught a ba" as NSString).size(withAttributes: [.font: font]).width
    passage.coordinate(withNormalizedOffset: .zero).withOffset(
      CGVector(dx: x, dy: font.lineHeight / 2)
    ).doubleTap()
    let choose = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@", "Define in context")
    ).firstMatch
    record("A selection in the margin")
    tap(choose)
    let sentence = app.staticTexts["definition.sentence"].firstMatch
    XCTAssertTrue(sentence.waitForExistence(timeout: 10))
    XCTAssertEqual(sentence.label, "He caught a bass.")
    XCTAssertTrue(app.staticTexts["bass"].firstMatch.exists)
    XCTAssertTrue(
      app.staticTexts["Open English Wordnet · 2026"].firstMatch.waitForExistence(timeout: 10))
    record("The dictionary on night paper")
  }

  private func checkFollowUp(file: StaticString = #filePath, line: UInt = #line) {
    let field = app.descendants(matching: .any)["margin.question"].firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 10), file: file, line: line)
    let keyboard = app.keyboards.firstMatch
    XCTAssertTrue(keyboard.waitForExistence(timeout: 10), file: file, line: line)
    XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY, file: file, line: line)
    XCTAssertTrue(field.isHittable, file: file, line: line)
  }

  func testDefineFromThePageStaysWithTheSecondOccurrence() throws {
    app.launchArguments += ["-deskTheme", "sepia", "-scale", "1"]
    let line = "A bass. I played the bass. The band joined."
    _ = try openArticle(paragraphs: ["The tide turned behind the stage.", line])
    let passage = self.passage(starting: line)
    XCTAssertTrue(passage.waitForExistence(timeout: 10))
    let font = UIFont(
      descriptor: try XCTUnwrap(UIFont.systemFont(ofSize: 20).fontDescriptor.withDesign(.serif)),
      size: 20)
    let x = ("A bass. I played the ba" as NSString).size(withAttributes: [.font: font]).width
    passage.coordinate(withNormalizedOffset: .zero).withOffset(
      CGVector(dx: x, dy: font.lineHeight / 2)
    ).press(forDuration: 0.8)
    record("Selecting the second bass")
    let define = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@", "Define")
    ).firstMatch
    XCTAssertTrue(define.waitForExistence(timeout: 10))
    let row = define.frame.minY...define.frame.maxY
    let ask = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == %@", "Ask")
    )
    XCTAssertTrue(
      ask.allElementsBoundByIndex.contains { $0.isHittable && row.contains($0.frame.midY) })
    tap(define)
    let sentence = app.staticTexts["definition.sentence"].firstMatch
    XCTAssertTrue(sentence.waitForExistence(timeout: 10))
    XCTAssertEqual(sentence.label, "I played the bass.")
    XCTAssertTrue(
      app.staticTexts["Open English Wordnet · 2026"].firstMatch.waitForExistence(timeout: 10))
    record("Defining a word from the page")
    if ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1" {
      let follow = app.buttons["Ask a follow-up"].firstMatch
      XCTAssertTrue(follow.waitForExistence(timeout: 120))
      record("The second bass in context")
      tap(follow)
      checkFollowUp()
      record("A direct follow-up")
    }
    tap(app.buttons["Done"].firstMatch)
    XCTAssertTrue(passage.waitForExistence(timeout: 10))
    XCTAssertTrue(passage.isHittable)
    record("Back at the selection")
  }

  func testLargeTypeKeepsTheFollowUpAboveTheKeyboard() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1")
    app.launchArguments += [
      "-deskTheme", "ink", "-scale", "1",
      "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityLarge.rawValue,
    ]
    _ = try openArticle(paragraphs: ["Bass swim by the pier.", "The tide turned."])
    tap(passage(starting: "Bass swim"))
    tap(app.buttons["Define"].firstMatch)
    let text = app.textViews["definition.passage"].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 10))
    text.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 22, dy: 18)).tap()
    let sentence = app.staticTexts["definition.sentence"].firstMatch
    XCTAssertTrue(sentence.waitForExistence(timeout: 10))
    XCTAssertEqual(sentence.label, "Bass swim by the pier.")
    let follow = app.buttons["Ask a follow-up"].firstMatch
    XCTAssertTrue(follow.waitForExistence(timeout: 120))
    if !follow.isHittable { app.swipeUp() }
    tap(follow)
    let field = app.descendants(matching: .any)["margin.question"].firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    let keyboard = app.keyboards.firstMatch
    XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
    XCTAssertTrue(field.isHittable)
    field.typeText("What is the clue?")
    let send = app.buttons["Ask on device"].firstMatch
    XCTAssertTrue(send.waitForExistence(timeout: 10))
    XCTAssertTrue(send.isHittable)
    XCTAssertLessThanOrEqual(send.frame.maxY, keyboard.frame.minY + 1)
    record("Asking at large type")
  }

  func testOfflineDefinitionCanStartAConversation() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1")
    app.launchArguments += ["-deskTheme", "sepia", "-scale", "1"]
    _ = try openPassage()
    tap(app.buttons["Define"].firstMatch)
    let text = app.textViews["definition.passage"].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 8))
    record("Tap a word in the passage")
    let font = UIFont(
      descriptor: try XCTUnwrap(UIFont.systemFont(ofSize: 20).fontDescriptor.withDesign(.serif)),
      size: 20)
    let x = ("He caught a ba" as NSString).size(withAttributes: [.font: font]).width
    text.coordinate(withNormalizedOffset: .zero).withOffset(
      CGVector(dx: x, dy: font.lineHeight / 2)
    ).tap()
    XCTAssertTrue(app.staticTexts["definition.sentence"].firstMatch.waitForExistence(timeout: 8))
    XCTAssertEqual(app.staticTexts["definition.sentence"].firstMatch.label, "He caught a bass.")
    let follow = app.buttons["Ask a follow-up"].firstMatch
    XCTAssertTrue(follow.waitForExistence(timeout: 90))
    XCTAssertTrue(app.staticTexts["bass"].firstMatch.exists)
    record("A definition in context")
    tap(follow)
    checkFollowUp()
    record("From a definition to a question")
  }

  func testOfflineConversationStaysWithThePassage() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_MODEL_CHECK"] == "1")
    let row = try openPassage()
    tap(app.buttons["Explain"].firstMatch)
    let answers = app.staticTexts.matching(
      NSPredicate(format: "label == %@", "Answered on this device"))
    XCTAssertTrue(answers.firstMatch.waitForExistence(timeout: 90))
    record("On-device explanation")
    let followUp = app.descendants(matching: .any)["margin.question"].firstMatch
    if !followUp.exists { app.swipeUp() }
    tap(followUp)
    let question = "Which verb tells us this is a fish?"
    followUp.typeText(question)
    tap(app.buttons["Ask on device"].firstMatch)
    let reply = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", "caught", "caught")
    ).matching(identifier: "margin.reply.2").firstMatch
    XCTAssertTrue(reply.waitForExistence(timeout: 60))
    let keep = app.buttons["Keep on device"].firstMatch
    if !keep.exists { app.swipeUp() }
    tap(keep)
    record("On-device follow-up")
    tap(app.navigationBars["In the margin"].buttons["Done"].firstMatch)
    tap(app.navigationBars.buttons["Back"].firstMatch)
    app.terminate()
    app.launch()
    tap(app.descendants(matching: .any)["Library"].firstMatch)
    tap(row)
    XCTAssertTrue(app.buttons["Listen"].firstMatch.waitForExistence(timeout: 10))
    let saved = app.buttons.matching(
      NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Lyrid’s answer", "kept")
    ).firstMatch
    if !saved.exists { app.swipeUp(velocity: .slow) }
    tap(saved)
    XCTAssertTrue(app.staticTexts[question].firstMatch.waitForExistence(timeout: 10))
    XCTAssertTrue(reply.waitForExistence(timeout: 10))
    record("Reopening a kept answer")
  }
}
