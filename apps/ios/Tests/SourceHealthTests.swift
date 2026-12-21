import XCTest

@testable import Marginalia

final class SourceHealthTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_000_000)

  private func feeds(_ json: String) throws -> SourceHealth {
    try JSONDecoder().decode(SourceHealth.self, from: Data(json.utf8))
  }

  private func readwise(_ json: String) throws -> FeedReadwise {
    try JSONDecoder().decode(FeedReadwise.self, from: Data(json.utf8))
  }

  func testOneSentenceForEachState() throws {
    let fine = try feeds(#"{"ready":true,"total":3,"failed":0,"failingTitle":null}"#)
    let off = try readwise(#"{"connected":false}"#)
    XCTAssertEqual(
      SourceHealth.report(fine, off, now: now).line, "Readwise not connected · 3 sources")
    XCTAssertEqual(
      SourceHealth.report(fine, try readwise(#"{"connected":true,"syncedAt":999990000}"#), now: now)
        .line, "Readwise synced just now · 3 sources")
    let empty = try feeds(#"{"ready":true,"total":0,"failed":0,"failingTitle":null}"#)
    XCTAssertEqual(
      SourceHealth.report(empty, try readwise(#"{"connected":true}"#), now: now).line,
      "Readwise first sync pending · No sources yet")
  }

  func testAFailureTakesTheLineOver() throws {
    let off = try readwise(#"{"connected":false}"#)
    let one = try feeds(#"{"ready":true,"total":3,"failed":1,"failingTitle":"Aeon"}"#)
    XCTAssertEqual(
      SourceHealth.report(one, off), .init(line: "“Aeon” couldn’t be fetched.", failed: true))
    let many = try feeds(#"{"ready":true,"total":3,"failed":2,"failingTitle":null}"#)
    XCTAssertEqual(
      SourceHealth.report(many, off), .init(line: "2 sources couldn’t be fetched.", failed: true))
    XCTAssertEqual(
      SourceHealth.report(many, try readwise(#"{"connected":true,"error":"No"}"#)),
      .init(line: "Readwise sync failed.", failed: true))
  }

  func testUnreadyCountsAreNotShown() throws {
    let waiting = try feeds(#"{"ready":false,"total":null,"failed":null,"failingTitle":null}"#)
    XCTAssertEqual(
      SourceHealth.report(waiting, try readwise(#"{"connected":false}"#)).line,
      "Checking source status…")
  }

  func testCatchUpNamesWhatIsDone() {
    XCTAssertEqual(
      CatchUp(articlesQueued: 0, itemsQueued: 0).line,
      "Catching up on what was saved without a key…")
    XCTAssertEqual(
      CatchUp(articlesQueued: 1, itemsQueued: 12).line,
      "Catching up on what was saved without a key: 12 items indexed for search and 1 article sent for margin notes so far."
    )
  }
}
