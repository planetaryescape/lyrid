import XCTest

@testable import Marginalia

@MainActor final class DeskImportTests: XCTestCase {
  private var calls = [(path: String, args: [String: Any])]()

  private func account(_ reply: @escaping (String) throws -> String) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak self] _, path, args in
      self?.calls.append((path, args))
      return Data(try reply(path).utf8)
    }
    return account
  }

  private func document(_ json: String) throws -> ImportedDocument {
    try JSONDecoder().decode(ImportedDocument.self, from: Data(json.utf8))
  }

  func testEachStepSaysWhatIsDone() throws {
    let pdf = try document(
      #"{"_id":"i","fileName":"Tea.pdf","status":"reading","step":"sections","pages":1200}"#)
    XCTAssertEqual(pdf.name, "Tea")
    XCTAssertEqual(pdf.done, ["Text from all \(1200.formatted()) pages"])
    XCTAssertEqual(pdf.current, "Finding its sections…")
    let book = try document(
      #"{"_id":"i","fileName":"b.epub","format":"epub","status":"reading","step":"point","units":12}"#)
    XCTAssertEqual(book.name, "Your EPUB")
    XCTAssertEqual(book.done, ["Text from its chapters", "12 reading parts from its chapters"])
  }

  func testReadyBookNamesItsLengthAndFirstPart() throws {
    let book = try document(
      #"{"_id":"i","fileName":"b.epub","format":"epub","status":"ready","step":"point","units":10,"minutes":95,"title":"Emma","articleId":"a","firstUnitTitle":"One","firstUnitMinutes":7}"#
    )
    XCTAssertEqual(book.facts, "10 reading sections of about 10 min")
    XCTAssertEqual(book.opening, "Starts with “One”, 7 min.")
  }

  func testFailureSaysWhy() throws {
    let scanned = try document(
      #"{"_id":"i","fileName":"t.pdf","status":"failed","step":"text","failure":"scanned"}"#)
    XCTAssertEqual(scanned.problem.heading, "Couldn’t read this PDF")
    XCTAssertEqual(scanned.problem.copy.sentence, "This PDF is scanned pages, with no text to read.")
    let broken = try document(
      #"{"_id":"i","fileName":"t.epub","format":"epub","status":"failed","step":"text","failure":"unreadable","diagnostic":{"code":"unexpected_failure"}}"#
    )
    XCTAssertEqual(broken.problem.heading, "Couldn’t complete this import")
  }

  func testSavesAndDismissesTheImport() async {
    let account = account { path in
      path == "documentImports:latest"
        ? #"{"_id":"i","fileName":"t.pdf","status":"ready","step":"point","articleId":"a"}"#
        : "null"
    }
    let model = DeskImport()
    await model.load(account)
    XCTAssertEqual(model.latest?.articleId, "a")
    await model.save(account)
    XCTAssertTrue(model.saved)
    XCTAssertEqual(calls.last?.args["articleId"] as? String, "a")
    await model.dismiss(account)
    XCTAssertNil(model.latest)
    XCTAssertEqual(calls.last?.path, "documentImports:dismiss")
    XCTAssertEqual(calls.last?.args["importId"] as? String, "i")
  }

  func testFailedDismissKeepsTheCardAndSignOutClearsIt() async {
    let account = account { path in
      guard path == "documentImports:latest" else { throw ReaderError.service }
      return #"{"_id":"i","fileName":"t.pdf","status":"ready","step":"point","articleId":"a"}"#
    }
    let model = DeskImport()
    await model.load(account)
    await model.dismiss(account)
    XCTAssertNotNil(model.latest)
    XCTAssertEqual(model.problem, "Couldn’t dismiss this import. Try again.")
    account.owner = nil
    await model.load(account)
    XCTAssertNil(model.latest)
  }

  func testChoosingWhereToLookGoesBackWhenTheAccountRefuses() async {
    var refuse = false
    let account = account { path in
      if path == "bible:preferences" { return #"{"enabled":true,"scope":"mixed"}"# }
      if refuse { throw ReaderError.service }
      return "null"
    }
    let sources = DeskSources()
    await sources.load(account)
    XCTAssertEqual(sources.scope, .mixed)
    await sources.choose(.bible, account)
    XCTAssertEqual(sources.scope, .bible)
    XCTAssertEqual(calls.last?.args["scope"] as? String, "bible")
    XCTAssertEqual(account.preferenceRevision, 1)
    refuse = true
    await sources.choose(.articles, account)
    XCTAssertEqual(sources.scope, .bible)
    XCTAssertEqual(sources.refused, .articles)
  }

  func testDeskStaysOnArticlesWhenBibleReadingIsOff() async {
    let account = account { _ in #"{"enabled":false,"scope":"bible"}"# }
    let sources = DeskSources()
    await sources.load(account)
    XCTAssertFalse(sources.enabled)
    XCTAssertEqual(sources.scope, .articles)
  }

  func testSavingALinkDoesNotDownloadIt() async throws {
    let account = account { path in
      path == "actions/addArticleByUrl:add" ? #"{"articleId":"a","alreadyExists":false}"# : "null"
    }
    let id = try await account.keepLink(URL(string: "https://example.org/tea")!) { _ in nil }
    XCTAssertEqual(id, "a")
    XCTAssertEqual(calls.map(\.path), ["actions/addArticleByUrl:add", "savedArticles:save"])
  }
}
