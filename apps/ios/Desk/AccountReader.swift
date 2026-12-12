import SwiftUI
import WebKit

@MainActor @Observable final class AccountReader: NSObject, WKNavigationDelegate, WKUIDelegate {
  nonisolated static let root = URL(string: "https://reader.bhekani.com/")!
  let browser: WKWebView
  var preferenceRevision = 0
  var owner: String?
  let preferences: UserDefaults
  var offlineOwner: String?
  var syncIssue: String?
  var syncing = false
  @ObservationIgnored weak var library: Library?
  @ObservationIgnored var transport: ((String, String, [String: Any]) async throws -> Data)?
  @ObservationIgnored var scheduled: Task<Void, Never>?
  @ObservationIgnored var inFlight = Set<UUID>()
  @ObservationIgnored var lastRefresh: (id: UUID, date: Date)?
  @ObservationIgnored var anotherPass = false
  var address: URL?
  private var requested: URL?
  var retryURL: URL { requested ?? address ?? Self.root }
  var failed = false
  var loading = false
  var reading: Bool { address?.path.hasPrefix("/read/") == true }
  var currentID: String? {
    guard let address, reading, address.pathComponents.count == 3 else { return nil }
    let unit = URLComponents(url: address, resolvingAgainstBaseURL: false)?.queryItems?.first {
      $0.name == "unit"
    }?.value
    return address.lastPathComponent + (unit.map { "?unit=" + $0 } ?? "")
  }
  private var observation: NSKeyValueObservation?

  init(configuration supplied: WKWebViewConfiguration? = nil, preferences: UserDefaults = .standard) {
    let configuration = supplied ?? WKWebViewConfiguration()
    self.preferences = preferences
    offlineOwner = preferences.string(forKey: "downloadOwner")
    configuration.allowsInlineMediaPlayback = true
    let channel = AccountChannel()
    configuration.userContentController.add(channel, name: "readingAccount")
    browser = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    channel.reader = self
    browser.navigationDelegate = self
    browser.uiDelegate = self
    browser.allowsBackForwardNavigationGestures = true
    browser.scrollView.contentInsetAdjustmentBehavior = .never
    observation = browser.observe(\.url, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.address = self?.browser.url }
    }
  }

  static func internalPage(_ url: URL) -> Bool {
    url.scheme == "https" && url.host == root.host && (url.port ?? 443) == 443 && url.user == nil
      && url.password == nil
  }

  nonisolated static func handoff(_ url: URL) -> URL? {
    guard url.isArticle, url.absoluteString.utf16.count <= 2000 else { return nil }
    var parts = URLComponents(url: root, resolvingAgainstBaseURL: false)
    parts?.queryItems = [URLQueryItem(name: "find", value: "1")]
    parts?.percentEncodedFragment =
      "article="
      + (url.absoluteString.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
    return parts?.url
  }

  func open(_ url: URL = root) {
    guard Self.internalPage(url) else { return }
    failed = false
    loading = true
    requested = url
    browser.load(URLRequest(url: url))
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if action.targetFrame?.isMainFrame == false {
      decisionHandler(.allow)
    } else if Self.internalPage(url) {
      if action.targetFrame == nil {
        open(url)
        decisionHandler(.cancel)
      } else {
        decisionHandler(.allow)
      }
    } else {
      if ["https", "http", "mailto"].contains(url.scheme),
        action.navigationType == .linkActivated || action.targetFrame == nil
      {
        UIApplication.shared.open(url)
      }
      decisionHandler(.cancel)
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    requested = nil
    loading = false
    failed = false
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    guard (error as NSError).code != NSURLErrorCancelled else { return }
    loading = false
    failed = true
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    failed = true
    loading = false
  }

  static let snapshotScript = """
    const body = document.querySelector('[data-article-body]');
    if (!body) return null;
    if (body.closest('.licensed-bible-view,.licensed-bible-text')) return {restricted:'true'};
    const copy = body.cloneNode(true);
    copy.querySelectorAll('.annotation-mark sup,.note-unfold,.companion-unfold,[data-reader-ui],[data-marginalia-ui],button,script,style').forEach(node => node.remove());
    const title = document.querySelector('article h1,main h1,h1')?.innerText || document.title;
    const meta = body.closest('article')?.dataset || {};
    return {title, html: copy.innerHTML, id: meta.readingId || '', unit: meta.readingUnit || '',
      source: meta.readingSource || '', author: meta.readingAuthor || ''};
    """

  func snapshot() async throws -> Story {
    guard let id = currentID, let url = address, Self.internalPage(url) else {
      throw ReaderError.empty
    }
    guard
      let result = try await browser.callAsyncJavaScript(
        Self.snapshotScript, arguments: [:], in: nil, contentWorld: .defaultClient)
        as? [String: String],
      currentID == id
    else { throw ReaderError.empty }
    if result["restricted"] != nil { throw ReaderError.licensed }
    guard let html = result["html"], !html.isEmpty else { throw ReaderError.empty }
    return try await Self.copy(result, at: url)
  }

  static func copy(_ result: [String: String], at url: URL) async throws -> Story {
    guard let html = result["html"], !html.isEmpty,
      result["id"] == url.lastPathComponent
    else { throw ReaderError.empty }
    let unit = result["unit"].flatMap { Int($0) }
    let id = url.lastPathComponent + (unit.map { "?unit=" + String($0) } ?? "")
    let title = result["title"] ?? "Article"
    return try await Task.detached {
      var story = try Story.extract("<article>" + html + "</article>", url: url)
      story.url = result["source"].flatMap { URL(string: $0) }.flatMap { $0.isArticle ? $0 : nil }
      story.author = result["author"].flatMap { $0.isEmpty ? nil : $0 }
      story.title = title
      story.remoteID = id
      return story
    }.value
  }
}

struct AccountPage: UIViewRepresentable {
  let reader: AccountReader
  func makeUIView(context: Context) -> WKWebView {
    return reader.browser
  }
  func updateUIView(_ uiView: WKWebView, context: Context) {}
}
