import CryptoKit
import XCTest

@testable import Marginalia

@MainActor final class BookUploadTests: XCTestCase {
  private var file = URL.temporaryDirectory

  override func setUp() async throws {
    file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".EPUB")
    try Data("book".utf8).write(to: file)
  }

  override func tearDown() async throws { try FileManager.default.removeItem(at: file) }

  private func account(_ reply: @escaping (String, [String: Any]) throws -> String)
    -> AccountReader
  {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { _, path, args in Data(try reply(path, args).utf8) }
    return account
  }

  private func upload(status: Int = 200, body: String = #"{"storageId":"file1"}"#) -> BookUpload {
    BookUpload(file: file, pause: .milliseconds(1)) { request, data in
      XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/epub+zip")
      XCTAssertEqual(data, Data("book".utf8))
      let response = HTTPURLResponse(
        url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
      return (Data(body.utf8), response)
    }
  }

  func testUploadsTheExactFileAndOpensTheFinishedBook() async throws {
    var paths = [String]()
    var polls = 0
    let account = account { path, args in
      paths.append(path)
      switch path {
      case "documentImports:generateUploadUrl":
        let digest = SHA256.hash(data: Data("book".utf8)).map { String(format: "%02x", $0) }
        XCTAssertEqual(args["sha256"] as? String, digest.joined())
        XCTAssertEqual(args["size"] as? Int, 4)
        return #""https://files.example/upload""#
      case "documentImports:start":
        XCTAssertEqual(args["storageId"] as? String, "file1")
        XCTAssertEqual(args["format"] as? String, "epub")
        return #"{"ok":true,"importId":"job"}"#
      case "documentImports:latest":
        polls += 1
        if polls == 1 { throw ReaderError.service }
        return polls == 2
          ? #"{"_id":"job","status":"reading","step":"point","units":12}"#
          : #"{"_id":"job","status":"ready","step":"point","articleId":"b1","title":"Middlemarch"}"#
      default: return "null"
      }
    }
    let upload = upload()
    XCTAssertTrue(BookUpload.isBook(file))
    try await upload.run(account)
    XCTAssertEqual(upload.stage, .ready(article: "b1", title: "Middlemarch"))
    await upload.clear(account)
    XCTAssertEqual(paths.last, "documentImports:dismiss")
  }

  func testExplainsRefusalsAndProtectedBooks() async throws {
    let refused = account { path, _ in
      path == "documentImports:start"
        ? #"{"ok":false,"error":"Two files are already being read."}"# : #""https://files.example""#
    }
    await XCTAssertThrowsErrorAsync(try await self.upload().run(refused)) {
      XCTAssertEqual($0.localizedDescription, "Two files are already being read.")
    }
    let locked = account { path, _ in
      switch path {
      case "documentImports:generateUploadUrl": #""https://files.example""#
      case "documentImports:start": #"{"ok":true,"importId":"job"}"#
      default: #"{"_id":"job","status":"failed","step":"text","failure":"protected"}"#
      }
    }
    await XCTAssertThrowsErrorAsync(try await self.upload().run(locked)) {
      XCTAssertEqual($0.localizedDescription, BookUpload.explain("protected"))
    }
    await XCTAssertThrowsErrorAsync(try await self.upload(status: 500).run(locked)) {
      XCTAssertEqual($0.localizedDescription, "The upload didn’t finish. Try again.")
    }
    locked.owner = nil
    await XCTAssertThrowsErrorAsync(try await self.upload().run(locked)) { _ in }
  }

  func testTryingAgainFollowsTheUploadedBookInsteadOfSendingItTwice() async throws {
    var starts = 0
    var connected = false
    let account = account { path, _ in
      switch path {
      case "documentImports:generateUploadUrl": return #""https://files.example""#
      case "documentImports:start":
        starts += 1
        return #"{"ok":true,"importId":"job"}"#
      default:
        guard connected else { throw ReaderError.service }
        return #"{"_id":"job","status":"ready","step":"point","articleId":"b1","title":"Emma"}"#
      }
    }
    let upload = upload()
    await XCTAssertThrowsErrorAsync(try await upload.run(account)) { _ in }
    connected = true
    try await upload.run(account)
    XCTAssertEqual(upload.stage, .ready(article: "b1", title: "Emma"))
    XCTAssertEqual(starts, 1)
  }

  func testTheReaderWhoAcceptsTheUploadMustStillBeSignedInWhenItStarts() async throws {
    let account = account { _, _ in
      XCTFail("A different account was asked for an upload URL")
      throw ReaderError.service
    }
    let book = upload()
    XCTAssertEqual(book.stage, .review)
    book.start(with: account)
    account.owner = "another reader"
    for _ in 0..<100 where book.stage == .sending {
      try await Task.sleep(for: .milliseconds(10))
    }
    guard case .failed = book.stage else { return XCTFail("The account changed") }
    book.start(with: account)
    XCTAssertEqual(book.stage, .review)
  }

  func testABookNeverReachesAnAccountThatSignedInDuringTheUpload() async throws {
    var paths = [String]()
    let account = account { path, _ in
      paths.append(path)
      return #""https://files.example""#
    }
    let upload = BookUpload(file: file, pause: .milliseconds(1)) { request, _ in
      await MainActor.run { account.owner = "someone else" }
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      return (Data(#"{"storageId":"file1"}"#.utf8), response)
    }
    await XCTAssertThrowsErrorAsync(try await upload.run(account)) {
      XCTAssertEqual($0 as? ReaderError, .login)
    }
    XCTAssertEqual(paths, ["documentImports:generateUploadUrl"])
  }

  func testRejectsAnEmptyBookBeforeUploading() async throws {
    try Data().write(to: file)
    let account = account { _, _ in
      XCTFail("Nothing should reach the account")
      return "null"
    }
    await XCTAssertThrowsErrorAsync(try await self.upload().run(account)) {
      XCTAssertEqual($0.localizedDescription, "That file is empty.")
    }
  }
}

@MainActor final class LibraryAskTests: XCTestCase {
  func testKeepsTheConversationAndListsCitedArticles() async throws {
    var questions = [[String: Any]]()
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { _, path, args in
      if path == "citedArticles:byIds" {
        XCTAssertEqual(args["ids"] as? [String], ["a1", "b_2"])
        return Data(#"[{"articleId":"a1","title":"Tea","source":"leaf.org","minutes":4.2}]"#.utf8)
      }
      XCTAssertEqual(path, "library:ask")
      questions.append(args)
      return Data(
        (questions.count == 1
          ? #"{"text":"- [Tea](/read/a1)\n- [Salt](/read/b_2) and [Tea](/read/a1)"}"#
          : #"{"problem":"Add a provider key."}"#).utf8)
    }
    let thread = LibraryThread()
    await thread.ask("  What about tea? ", account: account)
    XCTAssertNil(thread.problem)
    XCTAssertEqual(thread.exchanges.first?.question, "What about tea?")
    XCTAssertEqual(thread.exchanges.first?.articles.map(\.title), ["Tea"])
    XCTAssertEqual(thread.exchanges.first?.articles.first?.details, ["leaf.org", "5 min"])
    await thread.ask("And salt?", account: account)
    XCTAssertEqual(thread.exchanges.count, 1)
    XCTAssertEqual(thread.problem, "Add a provider key.")
    XCTAssertEqual((questions.last?["history"] as? [[String: String]])?.count, 2)
    XCTAssertNil(thread.waiting)
  }

  func testStopEndsAQuestionThatThePageNeverAnswers() async throws {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.browser.loadHTMLString(
      "<script>window.marginaliaReader = () => new Promise(() => { window.asked = true })</script>",
      baseURL: AccountReader.connection)
    let thread = LibraryThread()
    var ready = false
    for _ in 0..<200 where !ready {
      try await Task.sleep(for: .milliseconds(50))
      ready =
        try await account.browser.evaluateJavaScript("typeof window.marginaliaReader") as? String
        == "function"
    }
    XCTAssertTrue(ready)
    let asking = Task { await thread.ask("What about tea?", account: account) }
    var asked = false
    for _ in 0..<200 where !asked {
      try await Task.sleep(for: .milliseconds(50))
      asked = try await account.browser.evaluateJavaScript("window.asked === true") as? Bool == true
    }
    XCTAssertTrue(asked)
    let stopped = ContinuousClock.now
    asking.cancel()
    await asking.value
    XCTAssertLessThan(ContinuousClock.now - stopped, .seconds(5))
    XCTAssertNil(thread.waiting)
    XCTAssertNil(thread.problem)
    XCTAssertTrue(thread.exchanges.isEmpty)
  }

  func testLongQuestionsFitTheAccountLimitWithoutSplittingCharacters() {
    XCTAssertEqual("short".clipped(to: 2000), "short")
    let family = "👨‍👩‍👧‍👦"
    let text = String(repeating: "a", count: 1995) + family
    XCTAssertEqual(text.clipped(to: 2000), String(repeating: "a", count: 1995))
    XCTAssertEqual((text + "b").clipped(to: 1995 + family.utf16.count), text)
  }

  func testAnswerLinksStayInsideTheApp() {
    let item = AnswerText.blocks("* Read [Tea](/read/a1)")[0].items[0]
    let text = AnswerText.inline(item)
    XCTAssertEqual(String(text.characters), "Read Tea")
    XCTAssertEqual(text.runs.compactMap(\.link).first?.path, "/read/a1")
  }
}

func XCTAssertThrowsErrorAsync<T>(
  _ work: @autoclosure () async throws -> T, _ check: (Error) -> Void,
  file: StaticString = #filePath, line: UInt = #line
) async {
  do {
    _ = try await work()
    XCTFail("Expected an error", file: file, line: line)
  } catch { check(error) }
}
