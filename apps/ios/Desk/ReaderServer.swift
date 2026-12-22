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
      (1...65535).contains(parts.port ?? 443), parts.query == nil, parts.fragment == nil,
      parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
      let host = parts.host?.lowercased(), !host.isEmpty, !host.contains("*"),
      !host.hasSuffix(".convex.cloud"), !host.hasSuffix(".convex.site"),
      !text.contains("%"), !text.trimmingCharacters(in: CharacterSet(charactersIn: "/")).hasSuffix(":")
    else { return nil }
    let port = parts.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? ""
    let address = "https://\(host)\(port)"
    guard let url = URL(string: address + "/", encodingInvalidCharacters: false),
      url.host() == host, url.user == nil, url.password == nil,
      (url.port ?? 443) == (parts.port ?? 443),
      url.path == "/", url.query == nil, url.fragment == nil
    else { return nil }
    origin = address
    root = url
  }

  static func entered(_ value: String) -> Self? {
    let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
    if address.contains("://") { return Self(address) }
    guard let server = Self("https://" + address), let host = server.root.host(),
      host.contains(".") || host.contains(":") || host == "localhost"
    else { return nil }
    return server
  }

  static func selected(in preferences: UserDefaults) -> Self {
    preferences.string(forKey: preference).flatMap(Self.init) ?? .hosted
  }

  static var associatedWebCredentialDomains: [String] {
    let configured =
      Bundle.main.object(forInfoDictionaryKey: "AssociatedWebCredentialDomains") as? [String]
    return configured ?? [ReaderServer.hosted.root.host() ?? "reader.bhekani.com"]
  }

  func supportsNativePasskey(
    associatedDomains: [String] = ReaderServer.associatedWebCredentialDomains
  ) -> Bool {
    guard (root.port ?? 443) == 443, let host = root.host()?.lowercased() else { return false }
    return associatedDomains.contains { entry in
      let clean =
        entry.trimmingCharacters(in: .whitespacesAndNewlines)
        .lowercased()
        .split(separator: "?", maxSplits: 1)
        .first
        .map(String.init) ?? ""
      if clean.hasPrefix("*.") {
        let suffix = String(clean.dropFirst(1))
        return host.hasSuffix(suffix) && host.count > suffix.count
      }
      return host == clean
    }
  }

  var readingLists: URL {
    root.appending(path: "feeds").appending(queryItems: [
      URLQueryItem(name: "section", value: "reading-lists")
    ])
  }

  func contains(_ url: URL) -> Bool {
    url.scheme?.lowercased() == "https" && url.host()?.lowercased() == root.host()
      && (url.port ?? 443) == (root.port ?? 443) && url.user == nil && url.password == nil
  }

  func acceptsConnection(_ url: URL) -> Bool {
    contains(url) && url.path == "/ios" && url.query == nil && url.fragment == nil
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
