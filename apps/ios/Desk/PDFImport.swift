import SwiftUI
import UniformTypeIdentifiers

extension Story {
  static func pdf(_ document: PDFText, url: URL? = nil) -> Story {
    Story(
      title: document.title, url: url, paragraphs: document.paragraphs, author: document.author,
      pdfPages: document.pages, pdfDigest: document.digest)
  }
}

extension Library {
  @discardableResult
  func storePDF(_ document: PDFText) throws -> UUID {
    if let existing = stories.first(where: {
      $0.accountID == nil && $0.pdfDigest == document.digest
    }) {
      return existing.id
    }
    let story = Story.pdf(document)
    try add(story)
    return story.id
  }

  func openPDF(_ result: Result<URL, Error>) async {
    guard !importingPDF else {
      message = "Another PDF is opening. Wait for it to finish and try again."
      return
    }
    importingPDF = true
    defer { importingPDF = false }
    do {
      let url = try result.get()
      let document = try await Task.detached(priority: .userInitiated) { try PDFText.read(url) }
        .value
      pdfToOpen = try storePDF(document)
    } catch let error as CocoaError where error.code == .userCancelled {
      return
    } catch { message = error.localizedDescription }
  }

  func receivePDFs(from inbox: PDFInbox = PDFInbox()) async {
    guard !receivingPDFs else { return }
    receivingPDFs = true
    defer { receivingPDFs = false }
    var latest: UUID?
    do {
      let waiting = try await Task.detached { try inbox.pending() }.value
      for item in waiting {
        do {
          let document = try await Task.detached { try inbox.read(item) }.value
          latest = try storePDF(document)
          try await Task.detached { try inbox.remove(item) }.value
        } catch PDFReadError.missing {
          message = PDFReadError.missing.localizedDescription
          try await Task.detached { try inbox.remove(item) }.value
        } catch { message = error.localizedDescription }
      }
    } catch { message = error.localizedDescription }
    if let latest { pdfToOpen = latest }
  }
}

private struct PDFImporter: ViewModifier {
  @Environment(Library.self) private var library
  @Binding var isPresented: Bool
  let addBook: (URL) -> Void

  func body(content: Content) -> some View {
    content
      .fileImporter(isPresented: $isPresented, allowedContentTypes: [.pdf, .epub]) { result in
        if case .success(let url) = result, BookUpload.isBook(url) {
          addBook(url)
        } else {
          Task { await library.openPDF(result) }
        }
      }
  }
}

extension View {
  func documentImporter(isPresented: Binding<Bool>, addBook: @escaping (URL) -> Void) -> some View {
    modifier(PDFImporter(isPresented: isPresented, addBook: addBook))
  }
}

private struct DroppedPDF: Transferable {
  let text: Result<PDFText, Error>

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .pdf) { received in
      DroppedPDF(text: Result { try PDFText.read(received.file) })
    }
  }
}

private struct PDFDrop: ViewModifier {
  @Environment(Library.self) private var library
  let isEnabled: Bool

  func body(content: Content) -> some View {
    content.dropDestination(for: DroppedPDF.self, isEnabled: isEnabled && !library.importingPDF) {
      items, _ in
      guard items.count == 1, let item = items.first else {
        library.message = "Drop one PDF at a time."
        return
      }
      do { library.pdfToOpen = try library.storePDF(item.text.get()) } catch {
        library.message = error.localizedDescription
      }
    }
  }
}

extension View {
  func pdfDrop(isEnabled: Bool = true) -> some View {
    modifier(PDFDrop(isEnabled: isEnabled))
  }
}
