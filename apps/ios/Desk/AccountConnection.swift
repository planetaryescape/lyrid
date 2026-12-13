import Foundation
import WebKit

@MainActor final class AccountChannel: NSObject, WKScriptMessageHandler {
  weak var reader: AccountReader?

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
      AccountReader.internalPage(url), let key = message.body as? String, let reader,
      message.webView === reader.browser
    else { return }
    reader.connected(key.isEmpty ? nil : key)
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
      AccountReader.internalPage(url), let reader, message.webView === reader.browser,
      let part = message.body as? [String: String], let ticket = part["ticket"]
    else { return }
    reader.listeners[ticket]?(
      ReplyProgress(text: part["text"], model: part["model"], modelName: part["modelName"]))
  }
}

struct Refusal: LocalizedError, Equatable {
  let reason: String
  var errorDescription: String? { reason }
}

struct Acknowledgement: Decodable {
  init(from decoder: Decoder) throws {}
}

extension AccountReader {
  nonisolated private static let slow: Set = [
    "library:ask", "library:search", "companion:respond", "actions/summarize:generate",
    "actions/bible:defineEnglishWord", "actions/bible:explainOriginalWord",
  ]

  func connected(_ key: String?) {
    if owner != key {
      syncIssue = nil
      lastRefresh = nil
    }
    owner = key
    offlineOwner = key
    preferences.set(key, forKey: "downloadOwner")
    library?.activate(key)
    if key != nil { queueSync() }
  }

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
    struct Added: Decodable { let articleId: String }
    guard url.isArticle else { throw ReaderError.invalid }
    let path = "actions/addArticleByUrl:add"
    let added: Added
    do {
      added = try await invoke("action", path, ["url": url.absoluteString])
    } catch where (error as? ReaderError) == .service || error is Refusal {
      guard let html = try await page(url) else { throw ReaderError.service }
      guard html.utf8.count <= 4_000_000 else { throw ReaderError.size }
      added = try await invoke("action", path, ["url": url.absoluteString, "html": html])
    }
    try await send("savedArticles:save", ["articleId": added.articleId])
    return added.articleId
  }

  func downloadUnread() async throws -> Int {
    guard let owner, let library else { throw ReaderError.login }
    let items: [DeskService.Item] = try await query("articles:listUnread")
    var copies = await Story.importing(items)
    guard self.owner == owner else { throw ReaderError.login }
    try Task.checkCancellation()
    for i in copies.indices {
      guard let key = copies[i].remoteID else { continue }
      copies[i].accountID = owner
      copies[i].sync = ReaderSync(article: key)
    }
    let before = library.stories.count
    let held = Set(library.stories.map(\.id))
    try library.insert(copies.reversed())
    settle(library.stories.map(\.id).filter { !held.contains($0) })
    return library.stories.count - before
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
    let data: Data
    if let transport {
      data = try await transport(kind, path, args)
    } else {
      guard let url = browser.url, Self.internalPage(url) else { throw ReaderError.login }
      let script = """
        if (location.origin !== 'https://reader.bhekani.com') throw Error('Not connected');
        for (let i = 0; i < 40 && !window.marginaliaReader; i++) await new Promise(done => setTimeout(done, 200));
        if (!window.marginaliaReader) throw Error('Not connected');
        if (!navigator.onLine) throw Error('Offline');
        const controller = new AbortController();
        const requests = window.marginaliaRequests ??= {};
        if (ticket) requests[ticket] = controller;
        let timer;
        const timeout = new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(Error('Offline')));
          timer = setTimeout(() => controller.abort(), slow ? 120000 : kind === "action" ? 45000 : 20000);
        });
        try {
          const heard = progress => window.webkit.messageHandlers.readingReply.postMessage({ticket, ...progress});
          const request = window.marginaliaReader(account,kind,path,input,controller.signal, ticket ? heard : undefined);
          const result = await Promise.race([request, timeout]);
          return {value: JSON.stringify(result ?? null)};
        } catch (error) {
          if (typeof error?.data === 'string') return {refusal: error.data};
          throw error;
        } finally { clearTimeout(timer); delete requests[ticket]; }
        """
      let ticket = ticket.isEmpty && path == "library:ask" ? UUID().uuidString : ticket
      do {
        let value = try await withTaskCancellationHandler {
          try await browser.callAsyncJavaScript(
            script,
            arguments: [
              "kind": kind, "path": path, "input": args, "account": owner, "ticket": ticket,
              "slow": Self.slow.contains(path),
            ], in: nil, contentWorld: .page)
        } onCancel: {
          guard !ticket.isEmpty else { return }
          Task { @MainActor [browser] in
            _ = try? await browser.evaluateJavaScript(
              "window.marginaliaRequests?.['\(ticket)']?.abort(); null")
          }
        }
        let reply = value as? [String: String]
        if let reason = reply?["refusal"] { throw Refusal(reason: reason) }
        guard let json = reply?["value"] else { throw ReaderError.service }
        data = Data(json.utf8)
      } catch let refusal as Refusal { throw refusal } catch { throw ReaderError.service }
    }
    guard self.owner == owner else { throw ReaderError.login }
    if kind == "query" { try Task.checkCancellation() }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
