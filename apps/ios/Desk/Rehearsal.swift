#if DEBUG
  import Foundation

  @MainActor final class Rehearsal {
    static let current = Rehearsal(ProcessInfo.processInfo.environment)
    static let reader = "rehearsal"

    let library: Library
    private let replies: [String: Any]
    private let signedIn: Bool
    private let broken: Bool
    private let scene: String
    private let failing: String?
    let silent: Bool
    let arrival: URL?

    private init?(_ environment: [String: String]) {
      guard let path = environment["MARGINALIA_REHEARSAL"],
        let data = FileManager.default.contents(atPath: path),
        let replies = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { return nil }
      self.replies = replies
      signedIn = environment["MARGINALIA_SIGNED_OUT"] == nil
      broken = environment["MARGINALIA_BROKEN"] != nil
      scene = environment["MARGINALIA_SCENE"] ?? ""
      failing = environment["MARGINALIA_FAILING"]
      silent = failing == "companion:respond"
      arrival = environment["MARGINALIA_ARRIVAL"].flatMap(URL.init)
      let folder = URL.temporaryDirectory.appending(path: "rehearsal")
      try? FileManager.default.removeItem(at: folder)
      library = Library(directory: folder)
      if let domain = Bundle.main.bundleIdentifier {
        UserDefaults.standard.removePersistentDomain(forName: domain)
      }
      UserDefaults.standard.set(false, forKey: OfflineLibrary.switchKey)
      if let theme = environment["MARGINALIA_THEME"] {
        UserDefaults.standard.set(theme, forKey: DeskLook.key)
      }
    }

    private static let opening = "readerBootstrap:get"

    private func scene(of article: String?) -> String {
      let known = ["book", "bible", "feed"].first { name in
        let reply = replies["query \(Self.opening) (\(name))"] as? [String: Any]
        return article != nil && (reply?["article"] as? [String: Any])?["_id"] as? String == article
      }
      return known ?? scene
    }

    private var displayToken: String?

    func begin(_ account: AccountReader) {
      guard account.transport == nil else { return }
      account.transport = { [weak self, replies, broken, failing] kind, path, args in
        if broken || path == failing { throw ReaderError.unreachable }
        if path == "bible:activeLicensedReading", let token = self?.displayToken {
          return try JSONEncoder().encode(token)
        }
        let key = "\(kind) \(path)"
        let asked = args["articleId"] as? String
        let scene = self?.scene(of: asked) ?? ""
        guard
          var reply = replies["\(key) (\(scene))"] ?? replies[key] ?? replies["stub " + key]
        else {
          print("Rehearsal has no reply for", key)
          if kind == "mutation" { return Data("null".utf8) }
          throw ReaderError.service
        }
        if path == "bibleReading:readComparison", var reading = reply as? [String: Any],
          let token = args["displayToken"] as? String
        {
          self?.displayToken = token
          reading["token"] = token
          reply = reading
        }
        if path == "documentImports:generateUploadUrl" { reply = "http://127.0.0.1:9/upload" }
        if path == Self.opening, let asked, var opened = reply as? [String: Any],
          var article = opened["article"] as? [String: Any]
        {
          article["_id"] = asked
          opened["article"] = article
          reply = opened
        }
        return try JSONSerialization.data(withJSONObject: reply, options: .fragmentsAllowed)
      }
      account.door = { path, body, _ in
        let reply =
          switch path {
          case "/get-session":
            #"{"user":{"email":"reader@example.com","twoFactorEnabled":false}}"#
          case "/passkey/list-user-passkeys":
            #"[{"id":"k1","name":"iPhone passkey","createdAt":"2026-11-02T09:00:00.000Z"}]"#
          default: "{}"
          }
        return DoorReply(status: 200, body: Data(reply.utf8))
      }
      account.connected(signedIn ? Self.reader : nil)
    }
  }
#endif
