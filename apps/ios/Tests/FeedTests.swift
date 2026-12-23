import XCTest

@testable import Marginalia

@MainActor final class FeedTests: XCTestCase {
  func testNestedOPMLUsesTitlesAndIgnoresFolders() throws {
    let xml = """
      <opml><body>
        <outline text="Journals">
          <outline title="A &amp; B" text="Other" xmlUrl="https://a.test/rss"/>
          <outline title="" text="Column" xmlUrl="https://b.test/rss"/>
          <outline xmlUrl="https://c.test/rss"/>
        </outline>
      </body></opml>
      """
    let feeds = try FeedFile.parse(Data(xml.utf8))
    XCTAssertEqual(feeds.map(\.title), ["A & B", "Column", ""])
    XCTAssertEqual(
      feeds.map(\.url), ["https://a.test/rss", "https://b.test/rss", "https://c.test/rss"])
  }

  func testRejectsOversizedEmptyAndMalformedFilesBeforeImport() {
    let rows = String(repeating: "<outline xmlUrl='a'/>", count: 2001)
    for (file, expected): (Data, FeedFileError) in [
      (Data(count: 2 * 1024 * 1024 + 1), .size),
      (Data("<opml>\(rows)</opml>".utf8), .count),
      (Data("<opml/>".utf8), .empty),
      (Data("<opml><outline xmlUrl='a'/>".utf8), .invalid),
    ] {
      XCTAssertThrowsError(try FeedFile.parse(file)) {
        XCTAssertEqual($0 as? FeedFileError, expected)
      }
    }
  }

  func testSingleURLRequiresHTTPAndNoCredentials() {
    XCTAssertEqual(FeedEntry.single(" https://example.org/rss\n")?.title, "example.org")
    XCTAssertNil(FeedEntry.single("https://someone@example.org/feed"))
    XCTAssertNil(FeedEntry.single("feed://example.org/rss"))
    XCTAssertNil(FeedEntry.single("example.org"))
  }

  func testResumeOnlyReplaysUnconfirmedEntriesAndRequiresOriginalReader() async throws {
    let account = AccountReader()
    account.owner = "first"
    let entries = (0..<13).map { FeedEntry(url: "https://example.org/\($0)", title: "") }
    let progress = FeedImport(entries: entries, owner: "first")
    var batches: [[String]] = []
    account.transport = { kind, path, args in
      XCTAssertEqual(kind, "mutation")
      XCTAssertEqual(path, "feeds:addBatch")
      let batch = try XCTUnwrap(args["entries"] as? [[String: String]])
      batches.append(batch.compactMap { $0["url"] })
      if batches.count == 2 { return Data("[]".utf8) }
      return try JSONSerialization.data(
        withJSONObject: batch.map { ["url": $0["url"]!, "status": "created"] })
    }
    do {
      try await progress.resume(using: account)
      XCTFail("Incomplete acknowledgement")
    } catch { XCTAssertEqual(error as? FeedFileError, .incomplete) }
    XCTAssertEqual(progress.outcomes.count, 10)
    account.owner = "second"
    do {
      try await progress.resume(using: account)
      XCTFail("Changed accounts")
    } catch { XCTAssertEqual(batches.count, 2) }
    account.owner = "first"
    try await progress.resume(using: account)
    XCTAssertTrue(progress.complete)
    XCTAssertEqual(batches.map(\.count), [10, 3, 3])
    XCTAssertEqual(batches[1], batches[2])
    XCTAssertEqual(progress.outcomes.map(\.url), entries.map(\.url))
  }

  func testByteLimitAndOversizedEntryDoNotBlockLaterFeeds() async throws {
    let account = AccountReader()
    account.owner = "reader"
    let title = String(repeating: "漢", count: 2000)
    let feeds = (0..<7).map { FeedEntry(url: "https://a.test/\($0)", title: title) }
    let large = FeedEntry(url: "oversized", title: String(repeating: title, count: 6))
    let progress = FeedImport(entries: [large] + feeds, owner: "reader")
    var sizes: [Int] = []
    account.transport = { _, _, args in
      let batch = try XCTUnwrap(args["entries"] as? [[String: String]])
      sizes.append(batch.count)
      return try JSONSerialization.data(
        withJSONObject: batch.map { ["url": $0["url"]!, "status": "duplicate"] })
    }
    try await progress.resume(using: account)
    XCTAssertEqual(sizes, [5, 2])
    XCTAssertEqual(progress.outcomes.first?.status, .invalid)
    XCTAssertEqual(progress.outcomes.last?.status, .duplicate)
  }

  func testExpiredChecksStopAndNewerRequestsWaitForServer() {
    let status = FeedCheck(active: true, deadline: 5000, processed: 3, run: 7, total: nil)
    let now = Date(timeIntervalSince1970: 5)
    XCTAssertFalse(FeedCheck.checking(status, feeds: [], requested: 7, now: now))
    XCTAssertTrue(FeedCheck.checking(status, feeds: [], requested: 8, now: now))
    XCTAssertTrue(
      FeedCheck.checking(status, feeds: [], requested: nil, now: now.addingTimeInterval(-1)))
    XCTAssertFalse(FeedCheck.checking(nil, feeds: [], requested: nil, now: now))
  }

  func testPartialRemovalCountsIncludeReadwiseOverlapAndProtectedArticles() {
    let counts = FeedPreview(
      total: 300, unread: 50, unreadInReader: 4, all: 200, allInReader: 10, partial: true)
    XCTAssertTrue(counts.detail(.keep).contains("At least 300"))
    XCTAssertTrue(counts.detail(.unread).contains("4 also came from Readwise"))
    XCTAssertTrue(counts.detail(.all).contains("10 also came from Readwise"))
    XCTAssertTrue(counts.detail(.all).contains("highlights or notes stay"))
    XCTAssertTrue(counts.detail(.all).contains("Any share links to them stop working."))
    XCTAssertFalse(counts.detail(.keep).contains("share links"))
  }

  func testRemovalSaysWhenShareLinksStop() {
    var counts = FeedPreview(
      total: 9, unread: 2, unreadInReader: 0, all: 5, allInReader: 0, partial: false)
    counts.unreadShared = 0
    counts.allShared = 3
    XCTAssertTrue(counts.detail(.all).contains("Share links to 3 of them stop working."))
    XCTAssertFalse(counts.detail(.unread).contains("Share links"))
    XCTAssertFalse(counts.detail(.keep).contains("Share links"))
  }

  func testRefreshAndActionsUseAccountBridgeAndPreserveFeedsAfterFailure() async {
    let account = AccountReader()
    account.owner = "reader"
    let model = FeedSubscriptions(account: account, owner: "reader")
    var actions: [String] = []
    account.transport = { kind, path, _ in
      if kind == "action" { actions.append(path) }
      switch path {
      case "feeds:list":
        return Data(#"[{"_id":"a","url":"https://a.test","title":"Paper","isActive":true}]"#.utf8)
      case "feedSuggestions:list":
        return Data(#"[{"feedId":"a","offered":25,"opened":1}]"#.utf8)
      case "feedPolling:status", "readwise:syncNow": return Data("null".utf8)
      case "readwise:status": return Data(#"{"connected":true,"pendingAnnotations":3}"#.utf8)
      case "feeds:pollNow": return Data("8".utf8)
      default: throw ReaderError.service
      }
    }
    await model.refresh()
    XCTAssertEqual(model.feeds?.first?.title, "Paper")
    XCTAssertEqual(model.suggestions.first?.offered, 25)
    XCTAssertEqual(model.readwise?.pendingAnnotations, 3)
    await model.check()
    XCTAssertTrue(model.checking)
    await model.sync()
    XCTAssertEqual(actions, ["feeds:pollNow", "readwise:syncNow"])
    account.transport = { _, _, _ in throw ReaderError.service }
    await model.refresh()
    XCTAssertNotNil(model.refreshFailure)
    XCTAssertEqual(model.feeds?.first?.title, "Paper")
  }
}
