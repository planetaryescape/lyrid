import Foundation
import Observation

enum DeskErrand: Equatable, Sendable {
  case desk
  case resume
  case listen(UUID?)
  case time(Int)
  case story(UUID)
  case pdf
  case saved(URL)

  static let scheme = "lyrid"
  static let schemes: Set<String> = ["lyrid", "marginalia"]

  var url: URL {
    var parts = URLComponents()
    parts.scheme = Self.scheme
    switch self {
    case .desk: parts.host = "desk"
    case .resume: parts.host = "resume"
    case .listen(let id):
      parts.host = "listen"
      if let id { parts.path = "/" + id.uuidString }
    case .time(let minutes):
      parts.host = "desk"
      parts.queryItems = [URLQueryItem(name: "minutes", value: String(minutes))]
    case .story(let id):
      parts.host = "story"
      parts.path = "/" + id.uuidString
    case .pdf: parts.host = "pdf"
    case .saved(let link):
      parts.host = "saved"
      parts.queryItems = [URLQueryItem(name: "url", value: link.absoluteString)]
    }
    return parts.url ?? URL(filePath: "/")
  }

  init?(_ url: URL) {
    guard let scheme = url.scheme, Self.schemes.contains(scheme),
      let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return nil }
    let id = UUID(uuidString: String(parts.path.dropFirst()))
    switch parts.host {
    case "desk":
      guard let minutes = parts.queryItems?.first(where: { $0.name == "minutes" })?.value else {
        self = .desk
        return
      }
      guard let minutes = Int(minutes), [5, 10, 20, 30].contains(minutes) else { return nil }
      self = .time(minutes)
    case "resume": self = .resume
    case "listen": self = .listen(id)
    case "story":
      guard let id else { return nil }
      self = .story(id)
    case "pdf": self = .pdf
    case "saved":
      guard
        let link = parts.queryItems?.first(where: { $0.name == "url" })?.value
          .flatMap(URL.init(string:)), ["http", "https"].contains(link.scheme)
      else { return nil }
      self = .saved(link)
    default: return nil
    }
  }
}

@MainActor @Observable final class DeskDoor {
  enum Voice: Equatable {
    case reading(String)
    case paused(String)
    case locked
    case empty
  }

  static let shared = DeskDoor()
  var errand: DeskErrand?
  @ObservationIgnored var listen: ((UUID?) throws -> Voice)?
}
