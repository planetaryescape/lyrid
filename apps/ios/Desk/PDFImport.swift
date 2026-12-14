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
    } catch { message = error.plain }
  }

  func receivePDFs(from inbox: PDFInbox = PDFInbox()) async {
    guard !receivingPDFs else { return }
    receivingPDFs = true
    defer { receivingPDFs = false }
    let held = Set(stories.map(\.id))
    var latest: UUID?
    do {
      let waiting = try await Task.detached { try inbox.pending() }.value
      for item in waiting {
        do {
          let document = try await Task.detached { try inbox.read(item) }.value
          latest = try storePDF(document)
          try await Task.detached { try inbox.remove(item) }.value
        } catch  where error is PDFReadError || error is DecodingError {
          message = PDFReadError.missing.rawValue
          try await Task.detached { try inbox.remove(item) }.value
        }
      }
    } catch { message = error.plain }
    if let latest { sharedPDF = SharedPDF(id: latest, fresh: !held.contains(latest)) }
  }
}

struct SharedPDF: Equatable {
  let id: UUID
  let fresh: Bool
}

enum IncomingPDF: Equatable {
  case file(URL)
  case shared(SharedPDF, title: String)

  var title: String {
    switch self {
    case .file(let url): url.deletingPathExtension().lastPathComponent
    case .shared(_, let title): title
    }
  }
}

extension AccountReader {
  func adopt(_ pdf: SharedPDF) async throws -> Story {
    guard let library, let local = library.stories.first(where: { $0.id == pdf.id }) else {
      throw PDFReadError.missing
    }
    try await ready()
    let article = try await keepText(local.title, local.paragraphs, author: local.author)
    guard let story = await collect(article) else { return local }
    if pdf.fresh, library.stories.contains(local) {
      library.stories.removeAll { $0.id == local.id }
      library.save()
    }
    return story
  }
}

private struct PDFImporter: ViewModifier {
  @Environment(Library.self) private var library
  @Environment(AccountReader.self) private var account
  @Binding var isPresented: Bool
  @Binding var offered: IncomingPDF?
  let arrive: (URL) -> Void
  let add: (IncomingPDF) -> Void

  func body(content: Content) -> some View {
    content
      .fileImporter(isPresented: $isPresented, allowedContentTypes: [.pdf, .epub]) { result in
        guard case .success(let url) = result else {
          Task { await library.openPDF(result) }
          return
        }
        arrive(url)
      }
      .onChange(of: offered, initial: true) { _, pdf in
        guard let pdf, !account.signedIn else { return }
        offered = nil
        open(pdf)
      }
      .question(
        "Where should “\(offered?.title ?? "")” go?",
        isPresented: Binding(
          get: { offered != nil && account.signedIn }, set: { if !$0 { offered = nil } }),
        presenting: offered
      ) { pdf in
        Button("Add to your account") { add(pdf) }
        Button("Open on this device only") { open(pdf) }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text(
          "In your account, Marginalia writes margin notes and you can read it anywhere. On this device, the file isn’t uploaded."
        )
      }
  }

  private func open(_ pdf: IncomingPDF) {
    switch pdf {
    case .file(let url): Task { await library.openPDF(.success(url)) }
    case .shared(let shared, _): library.pdfToOpen = shared.id
    }
  }
}

extension View {
  func documentImporter(
    isPresented: Binding<Bool>, offered: Binding<IncomingPDF?>, arrive: @escaping (URL) -> Void,
    add: @escaping (IncomingPDF) -> Void
  ) -> some View {
    modifier(PDFImporter(isPresented: isPresented, offered: offered, arrive: arrive, add: add))
  }
}

enum DroppedDocument {
  static let types: [UTType] = [.pdf, .epub]
  private static let shelf = URL.temporaryDirectory.appending(path: "dropped")

  static func take(
    _ provider: NSItemProvider, _ done: @escaping @Sendable (Result<URL, Error>) -> Void
  ) {
    let type = types.first { provider.hasItemConformingToTypeIdentifier($0.identifier) }
    guard let type, let ending = type.preferredFilenameExtension else {
      done(.failure(PDFReadError.damaged))
      return
    }
    let name = provider.suggestedName
    provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { file, error in
      done(
        Result {
          if let error { throw error }
          guard let file else { throw PDFReadError.damaged }
          let title = URL(filePath: name ?? file.lastPathComponent).lastPathComponent
          let named = title.lowercased().hasSuffix("." + ending)
          try? FileManager.default.removeItem(at: shelf)
          try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
          let copy = shelf.appending(path: named ? title : title + "." + ending)
          try FileManager.default.copyItem(at: file, to: copy)
          return copy
        })
    }
  }
}

private struct DocumentDrop: ViewModifier {
  @Environment(Library.self) private var library
  let isEnabled: Bool
  let receive: (URL) -> Void

  func body(content: Content) -> some View {
    content.onDrop(
      of: isEnabled && !library.importingPDF ? DroppedDocument.types : [], isTargeted: nil
    ) { providers in
      guard providers.count == 1, let provider = providers.first else {
        library.message = "Drop one file at a time."
        return false
      }
      DroppedDocument.take(provider) { result in
        Task { @MainActor in
          do { receive(try result.get()) } catch { library.message = error.plain }
        }
      }
      return true
    }
  }
}

extension View {
  func documentDrop(isEnabled: Bool = true, receive: @escaping (URL) -> Void) -> some View {
    modifier(DocumentDrop(isEnabled: isEnabled, receive: receive))
  }
}
