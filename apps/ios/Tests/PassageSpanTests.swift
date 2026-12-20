import SQLite3
import XCTest

@testable import Marginalia

@MainActor final class PassageSpanTests: XCTestCase {
  private var folder: URL!
  private var reader: AccountReader!
  private var library: Library!
  private let lines = [
    "The kettle sang all morning.", "Nobody came.", "The tea went cold by noon.",
  ]

  override func setUp() async throws {
    folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    library = Library(directory: folder)
    reader = AccountReader(
      preferences: try XCTUnwrap(UserDefaults(suiteName: folder.lastPathComponent)))
    reader.library = library
    reader.connected("a")
    reader.scheduled?.cancel()
  }

  override func tearDown() async throws {
    reader.scheduled?.cancel()
    reader.preferences.removePersistentDomain(forName: folder.lastPathComponent)
    try? FileManager.default.removeItem(at: folder)
  }

  func testShortBrowserSelectionNeedsItsParagraphAndExactWordBoundary() async throws {
    var story = Story(title: "Sky", paragraphs: ["A new", "day.", "A new", "day."])
    let row = AccountMark(_id: "m", text: "new day", paragraphIndex: 2, kind: "highlight")
    var state = ReaderSync(article: "id")
    try await reader.exchangeInk(&story, state: &state, rows: [row])
    XCTAssertEqual(story.markedParagraphs, [2, 3])
    XCTAssertEqual(story.strokes(2).first?.text, "new")
    XCTAssertEqual(story.strokes(3).first?.text, "day")
    XCTAssertNil(story.span(of: "new day", near: nil))
    XCTAssertNil(story.span(of: "newday", near: 2))
    XCTAssertNil(story.span(of: "ne wday", near: 2))
  }

  func testAWebsiteMarkAcrossParagraphsShowsInEachOne() async throws {
    for quote in [
      "sang all morning. Nobody came. The tea", "sang all morning.Nobody came.The tea",
    ] {
      var story = Story(title: "Tea", paragraphs: lines, accountID: "a")
      var state = ReaderSync(article: "id")
      let row = AccountMark(
        _id: "m", text: quote, paragraphIndex: 0, kind: "highlight", color: "green")
      try await reader.exchangeInk(&story, state: &state, rows: [row])
      XCTAssertEqual(story.markedParagraphs, [0, 1, 2])
      XCTAssertEqual(state.otherMarks, [0, 1, 2])
      XCTAssertEqual(
        (0..<3).map { story.strokes($0).first?.text },
        ["sang all morning.", "Nobody came.", "The tea"])
      XCTAssertEqual(
        story.strokes(0).first?.range(in: lines[0]),
        (lines[0] as NSString).range(of: "sang all morning."))
    }
  }

  func testRemovingOnePieceRemovesTheWholeWebsiteMarkOnce() async throws {
    var story = Story(title: "Tea", paragraphs: lines, accountID: "a")
    var state = ReaderSync(article: "id")
    let row = AccountMark(
      _id: "m", text: "all morning. Nobody came.", paragraphIndex: 0, kind: "highlight",
      color: "green")
    try await reader.exchangeInk(&story, state: &state, rows: [row])
    let id = try XCTUnwrap(story.strokes(1).first?.id)
    story.ink?[id]?.color = "pink"
    XCTAssertEqual(story.strokes(0).first?.color, "pink")
    story.ink?[id] = nil
    var calls = [String]()
    reader.transport = { _, path, args in
      XCTAssertEqual(args["highlightId"] as? String, "m")
      calls.append(path)
      return Data("null".utf8)
    }
    try await reader.exchangeInk(&story, state: &state, rows: [row])
    XCTAssertEqual(calls, ["highlights:remove"])
    XCTAssertTrue(story.markedParagraphs.isEmpty)
  }

  func testASelectionExtendedAcrossParagraphsMarksEachPartInEitherDirection() {
    let first = (lines[0] as NSString).range(of: "morning.")
    let last = (lines[2] as NSString).range(of: "The tea")
    for span in [
      PassageSpan(0, first, through: 2, last), PassageSpan(2, last, through: 0, first),
    ] {
      var story = Story(title: "Tea", paragraphs: lines)
      XCTAssertEqual(story.words(in: span), "morning.\nNobody came.\nThe tea")
      story.mark(span, kind: "underline", color: "cobalt")
      XCTAssertEqual(
        (0..<3).map { story.strokes($0).map(\.text) },
        [["morning."], ["Nobody came."], ["The tea"]])
    }
    let same = PassageSpan(
      0, NSRange(location: 11, length: 4), through: 0, NSRange(location: 4, length: 6))
    XCTAssertEqual(
      Story(title: "Tea", paragraphs: lines).words(in: same), "kettle sang")
  }

  func testANoteOnAPassageAcrossParagraphsSitsBesideItsStart() {
    var story = Story(title: "Tea", paragraphs: lines, sync: ReaderSync(article: "id"))
    story.sync?.noteRows = [
      AccountNote(_id: "n", selectedText: "Nobody came. The tea went cold", contentPlain: "Sad")
    ]
    XCTAssertEqual(story.accountNotes(at: 1).map(\._id), ["n"])
    XCTAssertTrue(story.articleNotes.isEmpty)
    XCTAssertNil(story.span(of: "Nobody came. The coffee", near: nil))
  }

  func testWordingFromADisplayedBibleEditionIsNeverSaved() async throws {
    let edition = "An invented edition line"
    var story = Story(
      title: "Psalm", paragraphs: lines, remoteID: "a1", accountID: "a",
      sync: ReaderSync(article: "a1"))
    story.scripture = Scripture(reference: "Psalm 1", displayVersionId: 7)
    try library.add(story)
    reader.transport = { _, path, _ in
      switch path {
      case "readerBootstrap:get":
        return Data(#"{"article":{"_id":"a1","title":"Psalm","content":"A"},"isBook":false}"#.utf8)
      case "userNotes:listByArticle":
        return try JSONSerialization.data(withJSONObject: [
          ["_id": "n1", "selectedText": edition, "contentPlain": "My thought"],
          ["_id": "n2", "selectedText": "Nobody came.", "contentPlain": "Mine too"],
        ])
      case "impressions:getByArticle", "readingActivity:furthestPlace": return Data("null".utf8)
      case "savedArticles:isSaved", "lovedArticles:isLoved": return Data("false".utf8)
      default: return Data("[]".utf8)
      }
    }
    try await reader.reconcile(story.id, refresh: true)
    let rows = try XCTUnwrap(library.stories[0].sync?.noteRows)
    XCTAssertEqual(rows.map(\.selectedText), ["", "Nobody came."])
    XCTAssertEqual(rows.map(\.contentPlain), ["My thought", "Mine too"])
    XCTAssertFalse(try saved(edition))
  }

  func testOpeningTheLibraryClearsEditionWordingSavedByAnOlderBuild() throws {
    let edition = "An invented edition line"
    var story = Story(title: "Psalm", paragraphs: lines, sync: ReaderSync(article: "a1"))
    story.scripture = Scripture(reference: "Psalm 1", displayVersionId: 7)
    story.sync?.noteRows = (0..<400).map {
      AccountNote(_id: "n\($0)", selectedText: "\(edition) \($0)", contentPlain: "My thought")
    }
    try saveAsAnOlderBuild(story)
    XCTAssertTrue(try saved(edition))
    let opened = Library(directory: folder)
    XCTAssertEqual(opened.stories[0].sync?.noteRows?.allSatisfy(\.selectedText.isEmpty), true)
    XCTAssertEqual(opened.stories[0].articleNotes.count, 400)
    XCTAssertFalse(try saved(edition))
  }

  func testAnyTableCellScrollsToItsRow() {
    var story = Story(title: "Table", paragraphs: ["Before", "A", "B", "C", "D", "After"])
    story.looks = [
      1: LineLook(block: .cell(row: 0, column: 0, header: true)),
      2: LineLook(block: .cell(row: 0, column: 1, header: true)),
      3: LineLook(block: .cell(row: 1, column: 0, header: false)),
      4: LineLook(block: .cell(row: 1, column: 1, header: false)),
    ]
    XCTAssertEqual((0...6).map(story.lead), [0, 1, 1, 3, 3, 5, 6])
  }

  func testTheReadingLineGrowsWithTheWordsRead() {
    let story = Story(title: "Tea", paragraphs: ["aaaa", "bbbbbbbbbbbb", "cccc"])
    XCTAssertEqual([0, 1, 2, 3].map(story.share), [0, 0.2, 0.8, 1])
    XCTAssertEqual(Story(title: "Empty", paragraphs: []).share(before: 0), 0)
  }

  private func saveAsAnOlderBuild(_ story: Story) throws {
    var database: OpaquePointer?
    defer { sqlite3_close(database) }
    XCTAssertEqual(
      sqlite3_open(folder.appending(path: "Library.sqlite").path, &database), SQLITE_OK)
    let body = try JSONEncoder().encode(story).map { String(format: "%02x", $0) }.joined()
    XCTAssertEqual(
      sqlite3_exec(
        database,
        "INSERT INTO stories (id, rank, body) VALUES ('\(story.id.uuidString)', 1, x'\(body)')",
        nil, nil, nil), SQLITE_OK)
  }

  private func saved(_ words: String) throws -> Bool {
    let files = try FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    return try files.contains { try Data(contentsOf: $0).range(of: Data(words.utf8)) != nil }
  }
}
