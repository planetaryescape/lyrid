import Foundation
import XCTest
import LyridEffect

final class ReaderMapMatchingTests: XCTestCase {
  private func assertMatched(
    _ reply: [String: Any], _ expected: [Bool],
    file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertEqual(reply["kind"] as? String, "matched", file: file, line: line)
    XCTAssertEqual(reply["matches"] as? [Bool], expected, file: file, line: line)
  }

  func testUnicodeMatchesTheFoundationOracleWithoutLosingVowelSigns() {
    let cases = [
      ("Café", "cafe"), ("Cafe\u{0301}", "CAFÉ"),
      ("κόσμος", "κοσμοσ"), ("Straße", "STRASSE"), ("ﬀ", "ff"), ("①", "1"),
      ("Ｔｅａ", "tea"), ("İstanbul", "istanbul"), ("Istanbul", "ıstanbul"),
      ("각", "\u{1100}\u{1161}\u{11A8}"), ("Tea 𝄞 tea", "𝄞 tea"),
      ("A 👩🏽‍🚀 reads", "👩🏽‍🚀"), ("ПРИВЕТ", "привет"),
      ("क", "कि"), ("कि", "कि"), ("कु", "कि"), ("कि", "कु"), ("कु", "कु"),
      ("Tea", "\u{0301}"), ("Tea", "\u{093F}"), ("Tea", "\u{0E34}"),
    ]
    for (text, query) in cases {
      assertMatched(
        ReaderMapMatching.match(["query": query, "paragraphs": [[text]]]),
        [text.localizedStandardContains(query)])
    }
    assertMatched(
      ReaderMapMatching.match(["query": "कि", "paragraphs": [["क"], ["कि"], ["कु"]]]),
      [false, true, false])
    for query in ["\u{0301}", "\u{093F}", "\u{0E34}"] {
      assertMatched(
        ReaderMapMatching.match(["query": query, "paragraphs": [["Tea"], ["Other"]]]),
        [false, false])
    }
  }

  func testTrimsLikeSwiftAndMatchesEachFieldWithoutJoining() {
    let fields = [["Tea tea", "Tea"], ["Blue", "sky"], ["blue  sky"], ["blue\nsky"]]
    for query in [" tea ", "blue sky", "\u{0085}tea\u{0085}", " \n\t"] {
      let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
      assertMatched(
        ReaderMapMatching.match(["query": query, "paragraphs": fields]),
        fields.map { needle.isEmpty || $0.contains { $0.localizedStandardContains(needle) } })
    }
    assertMatched(
      ReaderMapMatching.match(["query": "blue sky", "paragraphs": fields]),
      [false, false, false, false])
  }

  func testBatchLimitsAreInclusiveAndRejectRatherThanTruncate() {
    let rows = Array(repeating: ["Tea"], count: ReaderMapMatching.maxParagraphs)
    assertMatched(
      ReaderMapMatching.match(["query": "tea", "paragraphs": rows]),
      Array(repeating: true, count: rows.count))
    XCTAssertEqual(
      ReaderMapMatching.match(["query": "tea", "paragraphs": rows + [["Tea"]]])["reason"] as? String,
      "too_large")
    let text = String(repeating: "𝄞", count: (ReaderMapMatching.maxUTF16 - 2) / 2)
    assertMatched(ReaderMapMatching.match(["query": "𝄞", "paragraphs": [[text]]]), [true])
    XCTAssertEqual(
      ReaderMapMatching.match(["query": "𝄞", "paragraphs": [[text + "a"]]])["reason"] as? String,
      "too_large")
    XCTAssertEqual(
      ReaderMapMatching.match([
        "query": String(repeating: "q", count: ReaderMapMatching.maxUTF16 + 1), "paragraphs": [],
      ])["reason"] as? String, "too_large")
  }

  func testInvalidRequestsReturnOnlyAnAllowlistedFailure() {
    let requests: [NSDictionary] = [
      [:], ["query": "private", "paragraphs": [[42]]],
      ["query": "private", "paragraphs": [[]]],
      ["query": "private", "paragraphs": [["a", "b", "c"]]],
      ["query": "private", "paragraphs": [["a"]], "story": "not accepted"],
    ]
    for request in requests {
      let reply = ReaderMapMatching.match(request)
      XCTAssertEqual(reply["kind"] as? String, "error")
      XCTAssertEqual(reply["reason"] as? String, "invalid_request")
      XCTAssertEqual(reply.count, 2)
    }
  }
}
