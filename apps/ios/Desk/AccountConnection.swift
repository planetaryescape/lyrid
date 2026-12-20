import Foundation
import OSLog
import WebKit

@MainActor final class AccountChannel: NSObject, WKScriptMessageHandler {
  weak var reader: AccountReader?

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
      let reader, reader.server.acceptsConnection(url), message.webView === reader.browser
    else { return }
    if let key = message.body as? String {
      reader.connected(key.isEmpty ? nil : reader.server.localKey(key))
    } else if let notice = message.body as? [String: String], let id = notice["deleted"] {
      reader.deleted(reader.server.localKey(id))
    }
  }
}

struct ReplyProgress: Equatable {
  var text: String?
  var model: String?
  var modelName: String?
}

@MainActor final class ReplyChannel: NSObject, WKScriptMessageHandler {
  weak var reader: AccountReader?

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
      let reader, reader.server.acceptsConnection(url), message.webView === reader.browser,
      let part = message.body as? [String: String], let ticket = part["ticket"]
    else { return }
    reader.listeners[ticket]?(
      ReplyProgress(text: part["text"], model: part["model"], modelName: part["modelName"]))
  }
}

struct Refusal: LocalizedError, Equatable {
  let reason: String
  init(reason: String) {
    self.reason = reason.replacing("in Your account", with: "in Settings")
  }
  var errorDescription: String? { reason }
}

struct Acknowledgement: Decodable {
  init(from decoder: Decoder) throws {}
}

extension AccountReader {
  nonisolated private static let log = Logger(
    subsystem: "xyz.planetaryescape.Marginalia", category: "account")
  nonisolated private static let slow: Set = [
    "library:ask", "library:search", "companion:respond",
    "actions/bible:defineEnglishWord", "actions/bible:explainOriginalWord",
  ]

  nonisolated private static func wait(_ kind: String, _ path: String) -> Int {
    if ["actions/summarize:generate", "actions/moreNotes:add"].contains(path) { return 600_000 }
    if slow.contains(path) { return 120_000 }
    return kind == "action" ? 45_000 : 20_000
  }

  func connected(_ key: String?, leaving: Bool = false) {
    if owner != key {
      offline.stop()
      syncIssue = nil
      gone = []
      lastRefresh = nil
    }
    owner = key
    signedOut = key == nil
    if key == nil, !leaving, offlineOwner != nil { return }
    plan.use(key)
    offlineOwner = key
    preferences.set(key, forKey: "downloadOwner")
    offline.load(key)
    library?.activate(key)
    if key != nil { queueSync() }
  }

  nonisolated private static func decode<T: Decodable>(_ type: T.Type, _ data: Data) async throws
    -> T
  { try JSONDecoder().decode(type, from: data) }

  func query<T: Decodable>(_ path: String, _ args: [String: Any] = [:]) async throws -> T {
    try await invoke("query", path, args)
  }

  func mutate<T: Decodable>(_ path: String, _ args: [String: Any]) async throws -> T {
    try await invoke("mutation", path, args)
  }

  func send(_ path: String, _ args: [String: Any]) async throws {
    let _: Acknowledgement = try await mutate(path, args)
  }

  func saveLink(
    _ url: URL, page: (URL) async throws -> String? = ArticlePage.read
  ) async throws -> Story {
    let story = try await readArticle(keepLink(url, page: page))
    settle([story.id])
    return story
  }

  func keepLink(
    _ url: URL, page: (URL) async throws -> String? = ArticlePage.read
  ) async throws -> String {
    struct Added: Decodable { let articleId: String; let needsText: Bool? }
    guard let owner else { throw ReaderError.login }
    guard url.isArticle else { throw ReaderError.invalid }
    let path = "actions/addArticleByUrl:add"
    let added: Added = try await invoke("action", path, ["url": url.absoluteString])
    if added.needsText == true {
      let missing = Refusal(
        reason:
          "The link is in your library. Open the page in Safari and share the article to Marginalia, or paste its text."
      )
      guard let html = try await page(url) else { throw missing }
      try Task.checkCancellation()
      guard owner == self.owner else { throw ReaderError.login }
      guard html.utf8.count <= ArticlePage.limit else { throw ReaderError.size }
      guard
        let copy = try? await Task.detached(operation: { try Story.extract(html, url: url.secured) }
        ).value,
        copy.wordCount >= Story.fewestWords
      else { throw missing }
      let text = copy.paragraphs.joined(separator: "\n\n")
      guard text.utf8.count <= 1_000_000 else { throw ReaderError.size }
      try Task.checkCancellation()
      guard owner == self.owner else { throw ReaderError.login }
      try await send(
        "articleExtraction:saveText",
        [
          "articleId": added.articleId, "title": String(copy.title.prefix(500)), "text": text,
        ])
    }
    guard owner == self.owner else { throw ReaderError.login }
    try await send("savedArticles:save", ["articleId": added.articleId])
    return added.articleId
  }

  func keepText(_ title: String, _ lines: [String], author: String? = nil) async throws -> String {
    struct Added: Decodable { let articleId: String }
    let text = lines.joined(separator: "\n")
    guard text.utf8.count <= 1_000_000 else {
      throw Refusal(reason: "This text is too long to keep in your account.")
    }
    var args = ["title": title, "text": text]
    args["author"] = author
    let added: Added = try await invoke("action", "actions/addText:add", args)
    try await send("savedArticles:save", ["articleId": added.articleId])
    return added.articleId
  }

  @discardableResult func collect(_ article: String) async -> Story? {
    guard let story = try? await readArticle(article) else { return nil }
    settle([story.id])
    return story
  }

  func stream<T: Decodable>(
    _ path: String, _ args: [String: Any], progress: @escaping (ReplyProgress) -> Void
  ) async throws -> T {
    let ticket = UUID().uuidString
    listeners[ticket] = progress
    defer { listeners[ticket] = nil }
    return try await invoke("action", path, args, ticket: ticket)
  }

  func invoke<T: Decodable>(
    _ kind: String, _ path: String, _ args: [String: Any], ticket: String = ""
  ) async throws -> T {
    try Task.checkCancellation()
    guard let owner else { throw ReaderError.login }
    if deviceAnswers && Companion.onlineOnly.contains(path) {
      throw Refusal(
        reason: "This needs an online answer. You can change how Marginalia answers in Settings.")
    }
    let data: Data
    let page = browser
    if let transport {
      data = try await transport(kind, path, args)
    } else {
      guard let url = page.url, server.acceptsConnection(url),
        let remoteOwner = server.remoteKey(owner)
      else { throw ReaderError.login }
      let script = """
        if (location.origin !== expectedOrigin) return {lost: 'page'};
        for (let i = 0; i < 40 && !window.marginaliaReader; i++) await new Promise(done => setTimeout(done, 200));
        if (!window.marginaliaReader) return {lost: 'page'};
        if (!navigator.onLine) return {lost: 'connection'};
        const controller = new AbortController();
        const requests = window.marginaliaRequests ??= {};
        if (ticket) requests[ticket] = controller;
        let timer;
        const timeout = new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(Error('Offline')));
          timer = setTimeout(() => controller.abort(), wait);
        });
        try {
          const heard = progress => window.webkit.messageHandlers.readingReply.postMessage({ticket, ...progress});
          const request = window.marginaliaReader(account,kind,path,input,controller.signal, ticket ? heard : undefined);
          const result = await Promise.race([request, timeout]);
          return {value: JSON.stringify(result ?? null)};
        } catch (error) {
          if (typeof error?.data === 'string') return {refusal: error.data};
          if (controller.signal.aborted || !navigator.onLine) return {lost: 'connection'};
          throw error;
        } finally { clearTimeout(timer); delete requests[ticket]; }
        """
      let ticket = ticket.isEmpty && path == "library:ask" ? UUID().uuidString : ticket
      do {
        let value = try await withTaskCancellationHandler {
          try await page.callAsyncJavaScript(
            script,
            arguments: [
              "kind": kind, "path": path, "input": args, "account": remoteOwner, "ticket": ticket,
              "expectedOrigin": server.origin,
              "wait": Self.wait(kind, path),
            ], in: nil, contentWorld: .page)
        } onCancel: {
          guard !ticket.isEmpty else { return }
          Task { @MainActor in
            _ = try? await page.evaluateJavaScript(
              "window.marginaliaRequests?.['\(ticket)']?.abort(); null")
          }
        }
        guard browser === page else { throw ReaderError.login }
        let reply = value as? [String: String]
        if let reason = reply?["refusal"] { throw Refusal(reason: reason) }
        if reply?["lost"] != nil { throw ReaderError.unreachable }
        guard let json = reply?["value"] else { throw ReaderError.service }
        if path == "account:deleteMine", kind == "mutation",
          try JSONDecoder().decode(String.self, from: Data(json.utf8)) == remoteOwner
        {
          data = try JSONEncoder().encode(owner)
        } else {
          data = Data(json.utf8)
        }
      } catch let known as any PlainError { throw known } catch { throw ReaderError.service }
    }
    if path == "account:deleteMine", kind == "mutation",
      let removed = try? JSONDecoder().decode(String.self, from: data), removed == owner
    {
      return try JSONDecoder().decode(T.self, from: data)
    }
    guard self.owner == owner, browser === page else { throw ReaderError.login }
    if kind == "query" { try Task.checkCancellation() }
    do {
      guard data.count > 64_000 else { return try JSONDecoder().decode(T.self, from: data) }
      let reply = try await Self.decode(T.self, data)
      guard self.owner == owner, browser === page else { throw ReaderError.login }
      return reply
    } catch ReaderError.login { throw ReaderError.login } catch {
      Self.log.error(
        "Reply to \(path, privacy: .public) was not understood: \(String(describing: error), privacy: .private)"
      )
      throw ReaderError.service
    }
  }
}
