import Foundation

enum DeskRoute: Equatable {
  case library(LibraryRequest)
  case article(Notebook.Place)
  case time(Int)
  case web
  case shelves, notes, room, feeds, bible, settings, readers, setup, display, desk, studyHelp

  init?(_ url: URL) {
    guard AccountReader.internalPage(url) else { return nil }
    if let request = LibraryRequest(url) {
      self = .library(request)
      return
    }
    let parts = url.pathComponents.filter { $0 != "/" }
    switch parts.first {
    case nil, "page": self = Self.window(url).map(Self.time) ?? .desk
    case "session" where parts.count == 2: self = Self.window(url).map(Self.time) ?? .web
    case "help" where parts == ["help", "deep-study"]: self = .studyHelp
    case "read" where parts.count == 2: self = .article(Self.place(parts[1], in: url))
    case "library": self = .shelves
    case "notes": self = .notes
    case "reading": self = .room
    case "display": self = .display
    case "feeds":
      let items = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems
      let lists = items?.first { $0.name == "section" }?.value == "reading-lists"
      self = lists ? .web : .feeds
    case "bible": self = .bible
    case "account": self = .settings
    case "readers": self = .readers
    case "setup": self = .setup
    default: return nil
    }
  }

  private static func window(_ url: URL) -> Int? {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems
    guard let minutes = items?.first(where: { $0.name == "m" })?.value.flatMap(Double.init),
      minutes > 0, minutes <= 180
    else { return nil }
    return (DeskTime.allCases.last { Double($0.rawValue) <= minutes } ?? .five).rawValue
  }

  private static func place(_ article: String, in url: URL) -> Notebook.Place {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems ?? []
    func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
    return Notebook.Place(
      article: article, quote: value("quote") ?? "", paragraph: value("p").flatMap(Int.init),
      unit: value("unit").flatMap(Int.init), note: value("note"), answer: value("answer"))
  }
}
