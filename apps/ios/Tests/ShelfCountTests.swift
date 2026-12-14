import XCTest

@testable import Marginalia

@MainActor final class ShelfCountTests: XCTestCase {
  private var answers = [
    "home:counts": #"{"countsReady":true,"waiting":41}"#,
    "articleMetadata:counts": #"{"ready":true,"saved":7,"loved":3}"#,
    "impressions:recentCount": "12", "scriptureKeeps:count": "2",
  ]

  private func account() -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak self] _, path, _ in
      guard let json = self?.answers[path] else { throw ReaderError.service }
      return Data(json.utf8)
    }
    return account
  }

  func testSavedCountsArticlesAndKeptPassages() async {
    let counts = ShelfCounts()
    await counts.load(account())
    XCTAssertEqual(counts.label(.upNext), "Up next · 41")
    XCTAssertEqual(counts.label(.saved), "Saved · 9")
    XCTAssertEqual(counts.label(.loved), "Loved · 3")
    XCTAssertEqual(counts.label(.finished), "Finished · 12")
    XCTAssertEqual(counts.label(.books), "Books")
  }

  func testUnreadyAndFailedCountsStayHidden() async {
    answers["home:counts"] = #"{"countsReady":false,"waiting":null}"#
    answers["scriptureKeeps:count"] = nil
    let counts = ShelfCounts()
    await counts.load(account())
    XCTAssertEqual(counts.label(.upNext), "Up next")
    XCTAssertEqual(counts.label(.saved), "Saved")
    XCTAssertEqual(counts.label(.loved), "Loved · 3")
  }

  func testAnotherAccountStartsEmpty() async {
    let account = account()
    let counts = ShelfCounts()
    await counts.load(account)
    account.owner = "you"
    answers = [:]
    await counts.load(account)
    XCTAssertTrue(counts.numbers.isEmpty)
  }
}
