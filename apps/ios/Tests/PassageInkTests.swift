import XCTest

@testable import Marginalia

@MainActor final class PassageInkTests: XCTestCase {
  func testOverlappingAndRepeatedQuotesRoundTrip() async throws {
    let reader = AccountReader()
    var story = Story(title: "A", paragraphs: ["banana", "𝄞 Tea tea tea", "a  b a\nb"])
    var state = ReaderSync(article: "id")
    let rows = ["ana", "tea", "a b"].enumerated().map { i, text in
      AccountMark(_id: String(i), text: text, paragraphIndex: i, kind: "highlight", occurrence: 1)
    }
    try await reader.exchangeInk(&story, state: &state, rows: rows)
    for (i, offset) in [3, 11, 5].enumerated() {
      let stroke = try XCTUnwrap(story.strokes(i).first)
      XCTAssertEqual(stroke.offset, offset)
      XCTAssertEqual(stroke.occurrence(in: story.paragraphs[i]), 1)
    }
  }

  func testAccountSelectionPreservesCodeIndentationAndPoetry() async throws {
    let lines = ["if x {\n    go()\n}", "The sky falls", "𝄞 The sky\n  falls again"]
    var story = Story(title: "Essay", paragraphs: lines)
    var state = ReaderSync(article: "id")
    let rows = try JSONDecoder().decode([AccountMark].self, from: Data("""
      [
        {"_id":"a","text":"{ go() }","source":"reader","kind":"highlight"},
        {"_id":"b","text":"sky falls","source":"marginalia","kind":"underline","paragraphIndex":2}
      ]
      """.utf8))
    try await AccountReader().exchangeInk(&story, state: &state, rows: rows)
    XCTAssertEqual(story.markedParagraphs, [0, 2])
    XCTAssertEqual(story.strokes(0).first?.text, "{\n    go()\n}")
    XCTAssertEqual(story.strokes(2).first?.range(in: lines[2]),
      (lines[2] as NSString).range(of: "sky\n  falls"))
  }

  func testSelectionUsesUTF16AndKeepsSecondOccurrenceAcrossRestart() throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let library = Library(directory: folder)
    let line = "Tea 𝄞 tea tea"
    let selected = (line as NSString).range(of: "tea", options: .backwards)
    var story = Story(title: "Essay", paragraphs: [line, "Another thought"])
    story.mark(0, range: selected, kind: "underline", color: "cobalt")
    story.mark(0, range: selected, kind: "underline", color: "graphite")
    story.mark(0, range: NSRange(location: 4, length: 1), kind: "highlight", color: "yellow")
    try library.add(story)
    let restored = try XCTUnwrap(Library(directory: folder).stories.first)
    XCTAssertEqual(restored.strokes(0).count, 1)
    XCTAssertEqual(restored.strokes(0).first?.range(in: line), selected)
    XCTAssertEqual(restored.strokes(0).first?.color, "graphite")
    XCTAssertEqual(ArticleMap.matches("tea", in: restored, onlyMarks: true), [0])
    XCTAssertEqual(ArticleMap.matches("thought", in: restored, onlyMarks: false), [1])
  }

  func testRemovalAfterLostCreateReplyUsesTheOriginalMark() async throws {
    let reader = AccountReader()
    reader.owner = "a"
    var story = Story(title: "Tea", paragraphs: ["Tea and toast"])
    var state = ReaderSync(article: "id")
    state.sendingStroke = PassageInk(
      paragraph: 0, text: "Tea", offset: 0, kind: "highlight", color: "pink", sentParagraph: 0)
    XCTAssertTrue(state.pending(story))
    var calls = [String]()
    reader.transport = { _, path, args in
      calls.append(path)
      XCTAssertEqual(args["highlightId"] as? String, "created")
      return Data("null".utf8)
    }
    let row = AccountMark(_id: "created", text: "Tea", paragraphIndex: 0, kind: "highlight", color: "pink")
    try await reader.exchangeInk(&story, state: &state, rows: [row])
    XCTAssertEqual(calls, ["highlights:remove"])
    XCTAssertNil(state.sendingStroke)
    XCTAssertTrue(story.markedParagraphs.isEmpty)
  }

  func testLegacyExactMatchAndRecolourDuringCreateRetry() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let library = Library(directory: folder)
    let reader = AccountReader()
    reader.owner = "a"
    reader.library = library
    library.activate("a")
    var story = Story(
      title: "Paper", paragraphs: ["a  b a b"], accountID: "a", sync: ReaderSync(article: "id"))
    story.mark(0, range: NSRange(location: 5, length: 3), kind: "highlight", color: "pink")
    try library.add(story)
    var state = try XCTUnwrap(story.sync)
    let legacy = AccountMark(_id: "legacy", text: "a b", paragraphIndex: 0, kind: "highlight", color: "pink")
    var calls = [String]()
    reader.transport = { _, path, args in
      calls.append(path)
      if path == "highlights:create" {
        XCTAssertEqual(args["color"] as? String, "pink")
        return Data(#""new""#.utf8)
      }
      XCTAssertEqual(args["color"] as? String, "blue")
      return Data("null".utf8)
    }
    var copy = story
    try await reader.exchangeInk(&copy, state: &state, rows: [legacy])
    XCTAssertEqual(copy.strokes(0).map(\.remote), ["legacy"])
    XCTAssertTrue(calls.isEmpty)
    state = try XCTUnwrap(story.sync)
    var pending = try XCTUnwrap(story.strokes(0).first)
    pending.sentParagraph = 0
    pending.sentOccurrence = 1
    state.sendingStroke = pending
    story.ink?[pending.id]?.color = "blue"
    try await reader.exchangeInk(&story, state: &state, rows: [])
    XCTAssertEqual(calls, ["highlights:create", "highlights:setColor"])
    XCTAssertEqual(state.ink?[pending.id]?.color, "blue")
  }

  func testRefreshMergesEditsByStrokeAndPreservesDeletion() {
    var a = PassageInk(paragraph: 0, text: "a", offset: 0, kind: "highlight", color: "yellow")
    let b = PassageInk(paragraph: 1, text: "b", offset: 0, kind: "underline", color: "cobalt")
    let start = [a.id: a, b.id: b]
    a.color = "pink"
    let now = [a.id: a]
    var sent = start
    sent[a.id]?.remote = "ack"
    let result = PassageInk.merge(start, now, sent)
    XCTAssertEqual(result?[a.id]?.remote, "ack")
    XCTAssertEqual(result?[a.id]?.color, "pink")
    XCTAssertNil(result?[b.id])
  }

  func testSyncedStrokeCanBeRecolouredAndRemovedWithoutChangingImportedMarks() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var library = Library(directory: folder)
    let reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    defer {
      reader.scheduled?.cancel()
      reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    }
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
    var story = Story(
      title: "Paper", paragraphs: ["Some tea tea"], accountID: "a", sync: ReaderSync(article: "id"))
    story.mark(0, range: NSRange(location: 9, length: 3), kind: "underline", color: "cobalt")
    try library.add(story)
    var calls = [String]()
    var remote: [String: Any]?
    reader.transport = { _, path, args in
      switch path {
      case "highlights:listByArticle":
        var rows: [[String: Any]] = [
          ["_id": "import", "text": "Some", "source": "reader", "kind": "highlight"]
        ]
        if let remote { rows.append(remote) }
        return try JSONSerialization.data(withJSONObject: rows)
      case "highlights:create":
        XCTAssertEqual(args["text"] as? String, "tea")
        XCTAssertEqual(args["kind"] as? String, "underline")
        XCTAssertEqual(args["clientKey"] as? String, story.ink?.keys.first?.uuidString)
        XCTAssertEqual(args["occurrence"] as? Int, 1)
        XCTAssertNil(remote)
        remote = args
        remote?["_id"] = "new"
        remote?["source"] = "marginalia"
        calls.append(path)
        return Data(#""new""#.utf8)
      case "highlights:setColor", "highlights:remove":
        XCTAssertEqual(args["highlightId"] as? String, "new")
        if path == "highlights:setColor" {
          remote?["color"] = args["color"]
        } else {
          remote = nil
        }
        calls.append(path)
        return Data("null".utf8)
      default: throw ReaderError.invalid
      }
    }
    try await reader.reconcile(story.id, refresh: false)
    let key = try XCTUnwrap(story.ink?.keys.first)
    XCTAssertEqual(library.stories[0].ink?[key]?.remote, "new")
    library.stories[0].ink?[key]?.color = "graphite"
    library.save()
    library = Library(directory: folder)
    reader.library = library
    library.activate("a")
    try await reader.reconcile(story.id, refresh: false)
    let row = try JSONDecoder().decode(
      AccountMark.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(remote)))
    var second = Story(title: story.title, paragraphs: story.paragraphs)
    var state = ReaderSync(article: "id")
    try await reader.exchangeInk(&second, state: &state, rows: [row])
    XCTAssertEqual(second.strokes(0).map(\.offset), [9])
    XCTAssertEqual(second.strokes(0).first?.color, "graphite")
    library.stories[0].ink?[key] = nil
    try await reader.reconcile(story.id, refresh: false)
    XCTAssertEqual(calls, ["highlights:create", "highlights:setColor", "highlights:remove"])
    XCTAssertEqual(library.stories[0].strokes(0).first?.imported, true)
    XCTAssertEqual(library.stories[0].strokes(0).count, 1)
  }
}
