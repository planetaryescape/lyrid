import XCTest

@testable import Marginalia

@MainActor final class PDFUploadTests: XCTestCase {
  private var file = URL.temporaryDirectory
  private var calls = [(path: String, args: [String: Any])]()

  override func setUp() async throws {
    file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".PDF")
    try Data("pages".utf8).write(to: file)
  }

  override func tearDown() async throws { try FileManager.default.removeItem(at: file) }

  private func account(latest: String) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak self] _, path, args in
      self?.calls.append((path, args))
      let answer =
        switch path {
        case "documentImports:generateUploadUrl": #""https://files.example/upload""#
        case "documentImports:start": #"{"ok":true,"importId":"job"}"#
        case "documentImports:latest": latest
        default: "null"
        }
      return Data(answer.utf8)
    }
    return account
  }

  private func upload() -> BookUpload {
    BookUpload(file: file, pause: .milliseconds(1)) { request, _ in
      XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/pdf")
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      return (Data(#"{"storageId":"file1"}"#.utf8), response)
    }
  }

  func testPDFIsSentAsAPDFAndOpensAsOneArticle() async throws {
    let account = account(
      latest: #"{"_id":"job","status":"ready","step":"point","articleId":"a","title":"Tea"}"#)
    let upload = upload()
    XCTAssertEqual(upload.kind, .pdf)
    try await upload.run(account)
    XCTAssertEqual(upload.stage, .ready(article: "a", title: "Tea"))
    XCTAssertFalse(upload.parted)
    for path in ["documentImports:generateUploadUrl", "documentImports:start"] {
      XCTAssertEqual(calls.first { $0.path == path }?.args["format"] as? String, "pdf", path)
    }
  }

  func testLongPDFOpensItsParts() async throws {
    let account = account(
      latest:
        #"{"_id":"job","status":"ready","step":"point","articleId":"a","title":"Tea","units":9}"#)
    let upload = upload()
    try await upload.run(account)
    XCTAssertTrue(upload.parted)
  }

  func testScannedPDFSaysWhy() async {
    let account = account(
      latest: #"{"_id":"job","status":"failed","step":"text","failure":"scanned"}"#)
    await XCTAssertThrowsErrorAsync(try await self.upload().run(account)) {
      XCTAssertEqual(
        $0.localizedDescription,
        "This PDF is scanned pages, with no text to read. Marginalia can only read PDFs that contain text."
      )
    }
  }

  func testLimitsMatchTheWebsite() throws {
    XCTAssertEqual(BookUpload.Kind.pdf.megabytes, 60)
    XCTAssertEqual(BookUpload.Kind.epub.megabytes, 32)
    let handle = try FileHandle(forWritingTo: file)
    try handle.truncate(atOffset: 33 * 1024 * 1024)
    try handle.close()
    XCTAssertThrowsError(try BookUpload.read(file, .epub)) {
      XCTAssertEqual(
        $0.localizedDescription,
        "That file is over 32 MB, which is more than Marginalia can read.")
    }
    XCTAssertEqual(try BookUpload.read(file, .pdf).0.count, 33 * 1024 * 1024)
  }
}
