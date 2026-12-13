import XCTest

@testable import Marginalia

final class BibleReferenceTests: XCTestCase {
  func testTypedReferencesMatchTheWebsite() {
    let places = [
      "colosians 2": "Colossians 2", "collosians 2": "Colossians 2",
      "Collossians 2:20–23": "Colossians 2:20-23", "Phillipians 4": "Philippians 4",
      "1 Thessalonnians 2": "1 Thessalonians 2", "col2:3-5": "Colossians 2:3-5",
      "Mathew 5": "Matthew 5", "1Corinthians13": "1 Corinthians 13", " psalm 23 ": "Psalms 23",
      "Song of Songs 2": "Song of Solomon 2", "John 1-3": "John 1-3", "jhn 3:16": "John 3:16",
    ]
    for (typed, expected) in places {
      XCTAssertEqual(BibleReference(typed)?.reference, expected, typed)
    }
  }

  func testTopicsAndImpossiblePlacesAreNotReferences() {
    for typed in [
      "Peter 2", "John 22", "Colosians 5", "collosians 2:23-20", "4 Thessalonnians 2",
      "about hope 2", "coffee 2", "John 3:16-4:2", "Colosians 2 and Romans 8", "Genesis 1-5",
      "John 0", "John 3:177", "",
    ] {
      XCTAssertNil(BibleReference(typed), typed)
    }
  }

  func testLengthComesFromTheListOrTheVerses() {
    XCTAssertEqual(BibleReference("Matthew 5-7")?.minutes, 15)
    XCTAssertEqual(BibleReference("John 3:16")?.minutes, 1)
    XCTAssertEqual(BibleReference("John 4")?.minutes, 4)
  }
}
