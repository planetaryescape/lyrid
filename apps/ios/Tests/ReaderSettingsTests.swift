import XCTest

@testable import Marginalia

final class ReaderSettingsTests: XCTestCase {
  func testCatalogueKeepsPreferredEditionsFirstAndFiltersByLanguage() {
    let editions = BibleEdition.sorted([
      BibleEdition(id: 345, title: "A modern Bible", language: "fr"),
      BibleEdition(id: 2692, title: "New American Standard Bible", language: "en"),
      BibleEdition(id: 111, title: "New International Version", language: "en"),
    ])
    XCTAssertEqual(editions.map(\.id), [111, 2692, 345])
    XCTAssertEqual(editions.filter { $0.matches("niv", language: "en") }.map(\.id), [111])
    XCTAssertTrue(editions.filter { $0.matches("2692", language: "fr") }.isEmpty)
    XCTAssertEqual(editions.filter { $0.matches("", language: "fr") }.map(\.id), [345])
  }

  func testAccountsWithoutModelKeysStillHaveSettings() throws {
    let data = Data(
      #"{"selected":{"annotations":null,"quick":null,"deep":null},"available":[]}"#.utf8)
    let catalogue = try JSONDecoder().decode(ModelCatalogue.self, from: data)
    XCTAssertTrue(catalogue.available.isEmpty)
    XCTAssertEqual(catalogue.selected.count, 3)
  }

  func testModelsNameTheirProviderOnlyWhenThereIsAChoice() throws {
    func names(_ providers: [String]) throws -> [String] {
      let rows = providers.map { #"{"id":"\#($0)","name":"Reader","provider":"\#($0)"}"# }
      let catalogue = try JSONDecoder().decode(
        ModelCatalogue.self,
        from: Data(#"{"selected":{},"available":[\#(rows.joined(separator: ","))]}"#.utf8))
      return catalogue.available.map(catalogue.name)
    }
    XCTAssertEqual(try names(["openai"]), ["Reader"])
    XCTAssertEqual(
      try names(["openrouter", "openai", "anthropic", "chatgpt", "other"]),
      [
        "Reader · OpenRouter", "Reader · OpenAI", "Reader · Anthropic", "Reader · ChatGPT plan",
        "Reader · other",
      ])
  }

  func testSettingsLinkToBothLegalPages() {
    XCTAssertEqual(
      LegalPage.allCases.map(\.address.absoluteString),
      ["https://reader.bhekani.com/privacy", "https://reader.bhekani.com/terms"])
  }
}
