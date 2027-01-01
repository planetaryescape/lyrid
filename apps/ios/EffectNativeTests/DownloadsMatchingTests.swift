import Foundation
import XCTest
import LyridEffect

final class DownloadsMatchingTests: XCTestCase {
  func testRawQueriesMatchTheFoundationOracle() throws {
    let fields = [
      "Tea", " tea ", "blue  sky", "blue\nsky", "Café", "Cafe\u{0301}", "Straße",
      "κόσμος", "İstanbul", "Istanbul", "Ｔｅａ", "ﬀ", "①",
      "각", "\u{1100}\u{1161}\u{11A8}", "A 👩🏽‍🚀 reads", "Tea 𝄞 tea", "क", "कि", "कु",
    ]
    let queries = [
      "", " ", " \n\t", " tea ", "\u{0085}tea\u{0085}", "blue sky", "CAFÉ", "STRASSE",
      "κοσμοσ", "istanbul", "ıstanbul", "tea", "ff", "1", "각", "👩🏽‍🚀", "𝄞 tea",
      "कि", "कु", "\u{0301}", "\u{093F}", "\u{0E34}",
    ]
    for query in queries {
      XCTAssertEqual(
        try DownloadsMatching.match(query: query, fields: fields).get(),
        fields.map { $0.localizedStandardContains(query) })
    }
    XCTAssertEqual(
      try DownloadsMatching.match(query: " tea ", fields: ["Tea", " tea "]).get(),
      [false, true])
    XCTAssertEqual(
      try DownloadsMatching.match(query: "कि", fields: ["क", "कि", "कु"]).get(),
      [false, true, false])
  }

  func testSourcePreservesAuthorAndUsesSwiftWhitespaceRules() {
    let url = URL(string: "https://www.example.invalid/private-path")
    for author in ["  Original Author\n", "\u{FEFF}", "www.Author"] {
      XCTAssertEqual(DownloadsMatching.source(author: author, url: url), author)
      XCTAssertEqual(DownloadsMatching.source(author: author, url: nil), author)
    }
    for author in [nil, "", " \n\t", "\u{0085}", "\u{2003}"] {
      XCTAssertEqual(
        DownloadsMatching.source(author: author, url: url), "example.invalid")
      XCTAssertEqual(DownloadsMatching.source(author: author, url: nil), "On my device")
    }
  }

  func testSourceUsesFoundationHostsAndLiteralReplacement() throws {
    let addresses = [
      "https://www.example.invalid/private-path",
      "https://news.www.example.invalid/path",
      "https://www.www.example.invalid/path",
      "https://WWW.example.invalid/path",
      "https://user:synthetic@example.invalid:8443/private-path?q=not-a-source#fragment",
      "https://café.invalid/path", "http://[::1]:3210/path",
      "file:///synthetic/document.pdf", "relative/path", "mailto:synthetic@example.invalid",
    ]
    for address in addresses {
      let url = try XCTUnwrap(URL(string: address))
      let expected = url.host()?.replacingOccurrences(of: "www.", with: "") ?? "On my device"
      XCTAssertEqual(DownloadsMatching.source(author: nil, url: url), expected)
    }
    XCTAssertEqual(
      DownloadsMatching.source(author: nil, url: URL(string: "https://news.www.example.invalid")),
      "news.example.invalid")
    XCTAssertEqual(
      DownloadsMatching.source(author: nil, url: URL(string: "https://www.www.example.invalid")),
      "example.invalid")
  }

  func testMatchesIndependentFieldsIncludingOrphanNotes() throws {
    let notes = [0: "Attached note", 999: "Orphan note"]
    let fields =
      ["Stored title", DownloadsMatching.source(author: "Original author", url: nil)]
      + Array(notes.values) + ["Blue", "sky"]
    let matches = try DownloadsMatching.match(query: "orphan", fields: fields).get()
    XCTAssertEqual(fields.enumerated().filter { matches[$0.offset] }.map(\.element), ["Orphan note"])
    XCTAssertEqual(
      try DownloadsMatching.match(query: "Blue sky", fields: fields).get(),
      Array(repeating: false, count: fields.count))
    XCTAssertEqual(
      try DownloadsMatching.match(query: "Original author", fields: fields).get(),
      [false, true] + Array(repeating: false, count: fields.count - 2))
    XCTAssertEqual(try DownloadsMatching.match(query: "title", fields: []).get(), [])
  }

  func testLimitsIncludeTheRawQueryAndEveryUTF16Field() throws {
    let fields = Array(repeating: "Tea", count: DownloadsMatching.maxFields)
    XCTAssertEqual(
      try DownloadsMatching.match(query: "tea", fields: fields).get(),
      Array(repeating: true, count: fields.count))
    XCTAssertThrowsError(
      try DownloadsMatching.match(query: "tea", fields: fields + ["Tea"]).get()
    ) { XCTAssertEqual($0 as? DownloadsMatching.Failure, .tooLarge) }

    let query = " 𝄞 "
    let text = String(repeating: "𝄞", count: (DownloadsMatching.maxUTF16 - query.utf16.count) / 2)
    XCTAssertEqual(
      try DownloadsMatching.match(query: query, fields: [text]).get(),
      [text.localizedStandardContains(query)])
    for tooLarge in [[text + "a"], [text, "a"]] {
      XCTAssertThrowsError(
        try DownloadsMatching.match(query: query, fields: tooLarge).get()
      ) { XCTAssertEqual($0 as? DownloadsMatching.Failure, .tooLarge) }
    }
    let maximumQuery = String(repeating: "q", count: DownloadsMatching.maxUTF16)
    XCTAssertEqual(try DownloadsMatching.match(query: maximumQuery, fields: []).get(), [])
    XCTAssertThrowsError(
      try DownloadsMatching.match(query: maximumQuery + " ", fields: []).get()
    ) { XCTAssertEqual($0 as? DownloadsMatching.Failure, .tooLarge) }
  }
}
