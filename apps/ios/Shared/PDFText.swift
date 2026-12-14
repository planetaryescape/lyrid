import CryptoKit
import Foundation
import PDFKit

enum PDFReadError: String, LocalizedError {
  case damaged = "Couldn’t read this PDF. Try a fresh copy."
  case protected = "This PDF is locked or does not allow copying text."
  case scanned = "This PDF has no selectable text. Choose a PDF with a text layer."
  case size = "Choose a PDF no larger than 60 MiB."
  case long = "This PDF has too much text. Split it into smaller files and try again."
  case transfer = "This PDF is too large to share. Open it from Files in Marginalia instead."
  case missing = "Part of this shared PDF is missing. Share it again or open it from Files."
  var errorDescription: String? { rawValue }
}

struct PDFText: Codable, Equatable, Sendable {
  static let maxBytes = 60 * 1024 * 1024
  let title: String
  let author: String?
  let paragraphs: [String]
  let pages: [Int]
  let digest: String

  static func read(_ url: URL, name: String? = nil) throws -> Self {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
    guard let size, size <= maxBytes else { throw PDFReadError.size }
    guard let document = PDFDocument(url: url) else { throw PDFReadError.damaged }
    return try extract(document, name: name ?? url.lastPathComponent)
  }

  static func read(data: Data, name: String) throws -> Self {
    guard data.count <= maxBytes else { throw PDFReadError.size }
    guard let document = PDFDocument(data: data) else { throw PDFReadError.damaged }
    return try extract(document, name: name)
  }

  private static func extract(_ document: PDFDocument, name: String) throws -> Self {
    guard !document.isLocked, document.allowsCopying else { throw PDFReadError.protected }
    guard document.pageCount > 0 else { throw PDFReadError.damaged }
    func clean(_ text: String?) -> String? {
      guard let value = text?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty
      else { return nil }
      return String(value.prefix(512))
    }
    let attributes = document.documentAttributes
    let title =
      clean(attributes?[PDFDocumentAttribute.titleAttribute] as? String)
      ?? clean(name.lowercased().hasSuffix(".pdf") ? String(name.dropLast(4)) : name) ?? "PDF"
    let author = clean(attributes?[PDFDocumentAttribute.authorAttribute] as? String)
    var paragraphs: [String] = []
    var pages: [Int] = []
    var size = 0
    var hash = SHA256()
    for i in 0..<document.pageCount {
      try Task.checkCancellation()
      try autoreleasepool {
        guard let page = document.page(at: i) else { throw PDFReadError.damaged }
        let text = page.string ?? ""
        size += text.utf8.count
        guard size <= 6 * 1024 * 1024 else { throw PDFReadError.long }
        hash.update(data: Data(text.utf8))
        hash.update(data: Data([0]))
        let blocks = split(text)
        paragraphs.append(contentsOf: blocks)
        pages.append(contentsOf: repeatElement(i + 1, count: blocks.count))
      }
    }
    guard !paragraphs.isEmpty else { throw PDFReadError.scanned }
    return PDFText(
      title: title, author: author, paragraphs: paragraphs, pages: pages,
      digest: Data(hash.finalize()).base64EncodedString())
  }

  static func split(_ text: String) -> [String] {
    var blocks: [String] = []
    var block = ""
    func flush() {
      if !block.isEmpty { blocks.append(block) }
      block = ""
    }
    for line in text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
      let value = line.trimmingCharacters(in: .whitespaces)
      guard !value.isEmpty else {
        flush()
        continue
      }
      if block.hasSuffix("\u{00AD}") {
        block.removeLast()
      } else if !block.isEmpty && !block.hasSuffix("-") {
        block.append(" ")
      }
      block += value
      if block.utf8.count >= 1200
        || (block.utf8.count >= 250 && ".!?。！？".contains(block.last ?? " "))
      {
        flush()
      }
    }
    flush()
    return blocks
  }
}
