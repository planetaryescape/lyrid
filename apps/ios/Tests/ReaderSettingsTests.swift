import XCTest

@testable import Marginalia

final class ReaderSettingsTests: XCTestCase {
  func testCatalogueShowsOnlyMobileEditionsStillAvailableForThisAccount() {
    let editions = BibleEdition.available([
      BibleEdition(id: 345, title: "A modern Bible", language: "fr"),
      BibleEdition(id: 2692, title: "New American Standard Bible", language: "en"),
      BibleEdition(id: 111, title: "New International Version", language: "en"),
      BibleEdition(id: 89, title: "La Biblia de las Américas", language: "es"),
      BibleEdition(id: 3034, title: "Berean Standard Bible", language: "en"),
    ])
    XCTAssertEqual(editions.map(\.id), [3034, 89, 2692])
    XCTAssertEqual(editions.filter { $0.matches("nasb", language: "en") }.map(\.id), [2692])
    XCTAssertTrue(editions.filter { $0.matches("2692", language: "es") }.isEmpty)
    XCTAssertEqual(editions.filter { $0.matches("", language: "es") }.map(\.id), [89])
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
