import UIKit
import XCTest

@testable import Marginalia

@MainActor final class PDFImportTests: XCTestCase {
  private var directory = URL.temporaryDirectory

  override func setUp() async throws {
    directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDown() async throws {
    try? FileManager.default.removeItem(at: directory)
  }

  private func document(_ lines: [String]) -> Data {
    let format = UIGraphicsPDFRendererFormat()
    format.documentInfo = [
      kCGPDFContextTitle as String: "Notes on tea", kCGPDFContextAuthor as String: "A. Reader",
    ]
    let pdf = UIGraphicsPDFRenderer(
      bounds: CGRect(x: 0, y: 0, width: 480, height: 700), format: format)
    return pdf.pdfData { context in
      for line in lines {
        context.beginPage()
        if !line.isEmpty {
          (line as NSString).draw(
            at: CGPoint(x: 30, y: 40), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
        }
      }
    }
  }

  func testPDFKeepsOriginalPagesButOnlyPersistsReadableText() async throws {
    let url = directory.appending(path: "Tea.pdf")
    try document(["Green tea.", "", "Black tea."]).write(to: url)
    let library = Library(directory: directory)
    await library.openPDF(.success(url))
    let story = try XCTUnwrap(library.stories.first)
    XCTAssertEqual(library.pdfToOpen, story.id)
    XCTAssertNil(story.url)
    XCTAssertNil(story.accountID)
    XCTAssertEqual(story.title, "Notes on tea")
    XCTAssertEqual(story.author, "A. Reader")
    XCTAssertEqual(story.paragraphs, ["Green tea.", "Black tea."])
    XCTAssertEqual(story.pdfPages, [1, 3])
    library.stories[0].notes[1] = "Keep"
    library.stories[0].position = 1
    try library.persist()
    library.pdfToOpen = nil
    await library.openPDF(.success(url))
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertEqual(library.pdfToOpen, story.id)
    try FileManager.default.removeItem(at: url)
    let reopened = Library(directory: directory)
    XCTAssertEqual(reopened.stories.first?.notes[1], "Keep")
    XCTAssertEqual(reopened.stories.first?.position, 1)
    XCTAssertEqual(reopened.stories.first?.paragraphs, story.paragraphs)
  }

  func testBadOrEmptyPDFDoesNotOpenOrSaveAnEmptyArticle() async throws {
    let url = directory.appending(path: "Empty.pdf")
    try document([""]).write(to: url)
    let library = Library(directory: directory)
    await library.openPDF(.success(url))
    XCTAssertEqual(library.message, PDFReadError.scanned.localizedDescription)
    XCTAssertNil(library.pdfToOpen)
    XCTAssertTrue(library.stories.isEmpty)
    try Data("ordinary text".utf8).write(to: url)
    await library.openPDF(.success(url))
    XCTAssertEqual(library.message, PDFReadError.damaged.localizedDescription)
    XCTAssertFalse(library.importingPDF)
    XCTAssertNil(library.pdfToOpen)
    XCTAssertTrue(library.stories.isEmpty)
  }

  func testSplitJoinsPrintedLinesAndPreservesParagraphBreaks() {
    XCTAssertEqual(
      PDFText.split("A soft hy\u{00AD}\nphen.\n\nA hard-\nwrap.\nAnother line."),
      ["A soft hyphen.", "A hard-wrap. Another line."])
  }

  func testSharedTextSurvivesFailedStoreThenOpensOnce() async throws {
    let inbox = PDFInbox(service: "test." + UUID().uuidString)
    let lines = (0..<260).map { _ in UUID().uuidString }
    let text = PDFText(
      title: "Book", author: nil, paragraphs: lines, pages: Array(1...lines.count), digest: "test")
    try inbox.save(text)
    let delivery = try XCTUnwrap(inbox.pending().first)
    defer { try? inbox.remove(delivery) }
    XCTAssertGreaterThan(delivery.count, 1)
    XCTAssertEqual(try inbox.read(delivery), text)
    let blocked = directory.appending(path: "not-a-directory")
    try Data().write(to: blocked)
    let failed = Library(directory: blocked)
    await failed.receivePDFs(from: inbox)
    XCTAssertNil(failed.sharedPDF)
    XCTAssertEqual(try inbox.pending().count, 1)
    let library = Library(directory: directory)
    await library.receivePDFs(from: inbox)
    XCTAssertEqual(library.stories.first?.paragraphs, lines)
    let id = try XCTUnwrap(library.stories.first?.id)
    XCTAssertEqual(library.sharedPDF, SharedPDF(id: id, fresh: true))
    XCTAssertNil(library.pdfToOpen)
    XCTAssertTrue(try inbox.pending().isEmpty)
    library.sharedPDF = nil
    await library.receivePDFs(from: inbox)
    XCTAssertNil(library.sharedPDF)
    try inbox.save(text)
    await library.receivePDFs(from: inbox)
    XCTAssertEqual(library.sharedPDF, SharedPDF(id: id, fresh: false))
    XCTAssertEqual(library.stories.count, 1)
    XCTAssertEqual(Library(directory: directory).stories.first?.paragraphs, lines)
  }

  func testASharedPDFCanBeTakenBack() throws {
    let inbox = PDFInbox(service: "test." + UUID().uuidString)
    let text = PDFText(title: "Book", author: nil, paragraphs: ["A"], pages: [1], digest: "test")
    let kept = try inbox.save(text)
    XCTAssertEqual(try inbox.pending().map(\.id), [kept.id])
    try inbox.remove(kept)
    XCTAssertTrue(try inbox.pending().isEmpty)
  }

  func testADamagedSharedPDFIsReportedOnce() async throws {
    let inbox = PDFInbox(service: "test." + UUID().uuidString)
    try inbox.save(
      PDFText(title: "Book", author: nil, paragraphs: [], pages: [], digest: "test"))
    let library = Library(directory: directory)
    await library.receivePDFs(from: inbox)
    XCTAssertEqual(library.message, PDFReadError.missing.rawValue)
    XCTAssertTrue(try inbox.pending().isEmpty)
    library.message = nil
    await library.receivePDFs(from: inbox)
    XCTAssertNil(library.message)
  }
}
