import Foundation

struct ReaderServer: Equatable, Sendable {
  static let hosted = ReaderServer("https://reader.bhekani.com")!
  static let preference = "readerOrigin"
  let origin: String
  let root: URL

  init?(_ input: String) {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: text, encodingInvalidCharacters: false),
      parts.scheme?.lowercased() == "https", parts.user == nil, parts.password == nil,
      parts.port == nil || parts.port == 443, parts.query == nil, parts.fragment == nil,
      parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
      let host = parts.host?.lowercased(), !host.isEmpty,
      let url = URL(string: "https://\(host)/", encodingInvalidCharacters: false),
      url.host() == host, url.user == nil, url.password == nil, url.port == nil,
      url.path == "/", url.query == nil, url.fragment == nil
    else { return nil }
    origin = "https://\(host)"
    root = url
  }

  static func selected(in preferences: UserDefaults) -> Self {
    preferences.string(forKey: preference).flatMap(Self.init) ?? .hosted
  }

  var readingLists: URL {
    root.appending(path: "feeds").appending(queryItems: [
      URLQueryItem(name: "section", value: "reading-lists")
    ])
  }

  func contains(_ url: URL) -> Bool {
    url.scheme?.lowercased() == "https" && url.host()?.lowercased() == root.host()
      && (url.port ?? 443) == 443 && url.user == nil && url.password == nil
  }

  func localKey(_ reader: String) -> String {
    self == .hosted ? reader : origin + "|" + reader
  }

  func remoteKey(_ local: String) -> String? {
    if self == .hosted { return local.contains("|") ? nil : local }
    let prefix = origin + "|"
    guard local.hasPrefix(prefix) else { return nil }
    return String(local.dropFirst(prefix.count))
  }
}
