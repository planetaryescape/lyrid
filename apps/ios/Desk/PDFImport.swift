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
  @Environment(AccountReader.self) private var account
  @Binding var isPresented: Bool
  @Binding var offered: URL?
  let upload: (URL) -> Void

  func body(content: Content) -> some View {
    content
      .fileImporter(isPresented: $isPresented, allowedContentTypes: [.pdf, .epub]) { result in
        guard case .success(let url) = result else {
          Task { await library.openPDF(result) }
          return
        }
        if BookUpload.isBook(url) { upload(url) } else { offered = url }
      }
      .onChange(of: offered) { _, url in
        guard let url, account.owner == nil else { return }
        offered = nil
        Task { await library.openPDF(.success(url)) }
      }
      .confirmationDialog(
        "Where should “\(offered?.deletingPathExtension().lastPathComponent ?? "")” go?",
        isPresented: Binding(
          get: { offered != nil && account.owner != nil }, set: { if !$0 { offered = nil } }),
        titleVisibility: .visible, presenting: offered
      ) { url in
        Button("Add to your account") { upload(url) }
        Button("Open on this device only") { Task { await library.openPDF(.success(url)) } }
      } message: { _ in
        Text(
          "In your account, Marginalia writes margin notes and you can read it anywhere. On this device, the file isn’t uploaded."
        )
      }
  }
}

extension View {
  func documentImporter(
    isPresented: Binding<Bool>, offered: Binding<URL?>, upload: @escaping (URL) -> Void
  ) -> some View {
    modifier(PDFImporter(isPresented: isPresented, offered: offered, upload: upload))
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
