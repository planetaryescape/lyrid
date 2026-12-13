import Foundation

enum DeskRoute: Equatable {
  case library(LibraryRequest)
  case article(Notebook.Place)
  case shelves, notes, room, feeds, bible, settings, readers, setup, display, desk

  init?(_ url: URL) {
    guard AccountReader.internalPage(url) else { return nil }
    if let request = LibraryRequest(url) {
      self = .library(request)
      return
    }
    let parts = url.pathComponents.filter { $0 != "/" }
    switch parts.first {
    case nil, "page": self = .desk
    case "read" where parts.count == 2: self = .article(Self.place(parts[1], in: url))
    case "library", "saved": self = .shelves
    case "notes": self = .notes
    case "reading": self = .room
    case "display": self = .display
    case "feeds": self = .feeds
    case "bible": self = .bible
    case "account": self = .settings
    case "readers": self = .readers
    case "setup": self = .setup
    default: return nil
    }
  }

  private static func place(_ article: String, in url: URL) -> Notebook.Place {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems ?? []
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
    return Notebook.Place(
      article: article, quote: value("quote") ?? "", paragraph: value("p").flatMap(Int.init),
      unit: value("unit").flatMap(Int.init), note: value("note"), answer: value("answer"))
  }
}
