import Foundation

struct SharedPage: Codable, Sendable {
  let url: URL
  let html: String

  static let inbox = PDFInbox(service: "xyz.planetaryescape.Marginalia.pages")

  static func discard(_ url: URL) throws {
    for item in try inbox.pending() {
      guard let page = try? inbox.page(item) else { continue }
      if page.url == url { try inbox.remove(item) }
    }
  }
}
