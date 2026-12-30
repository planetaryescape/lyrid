import SwiftUI
import WebKit

@MainActor @Observable final class AccountReader: NSObject, WKNavigationDelegate, WKUIDelegate {
  nonisolated static var root: URL { ReaderServer.selected(in: .standard).root }
  nonisolated static var connection: URL { root.appending(path: "ios") }
  private(set) var server: ReaderServer
  private(set) var browser: WKWebView
  var preferenceRevision = 0
  var deletedArticles = Set<String>()
  var owner: String?
  let preferences: UserDefaults
  private(set) var measuringSince: [String: Date] {
    didSet { preferences.set(measuringSince, forKey: "measuringSince") }
  }

  func measure(_ enabled: Bool, for reader: String, now: Date = .now) {
    guard !enabled || reader == owner else { return }
    measuringSince[reader] = enabled ? now : nil
  }

  func measuring(_ reader: String?) -> Bool {
    guard let reader, reader == (owner ?? offlineOwner) else { return false }
    return measuringSince[reader] != nil
  }

  let plan: PlanSession
  var offlineOwner: String?
  var syncIssue: String?
  var signedOut = false
  @ObservationIgnored var removingDownloads = false
  @ObservationIgnored var gone = Set<UUID>()
  @ObservationIgnored var refusals = [UUID: Int]()
  var syncing = false
  @ObservationIgnored weak var library: Library?
  let offline: OfflineLibrary
  @ObservationIgnored var transport: ((String, String, [String: Any]) async throws -> Data)?
  @ObservationIgnored var scheduled: Task<Void, Never>?
  @ObservationIgnored var inFlight = Set<UUID>()
  @ObservationIgnored var lastRefresh: (id: UUID, date: Date)?
  @ObservationIgnored var anotherPass = false
  @ObservationIgnored var door:
    ((String, [String: Any]?, [String: String]) async throws -> DoorReply)?
  @ObservationIgnored var listeners = [String: (ReplyProgress) -> Void]()
  @ObservationIgnored private var retry: Task<Void, Never>?
  @ObservationIgnored private var failures = 0
  private(set) var leavingOnDevice = false
  var failed = false
  private(set) var missingBridge = false
  var loading = false

  init(configuration supplied: WKWebViewConfiguration? = nil, preferences: UserDefaults = .standard)
  {
    self.preferences = preferences
    let selected = ReaderServer.selected(in: preferences)
    server = selected
    measuringSince = preferences.dictionary(forKey: "measuringSince") as? [String: Date] ?? [:]
    offline = OfflineLibrary(preferences: preferences)
    let previous = preferences.string(forKey: "downloadOwner").flatMap { key in
      selected.remoteKey(key) == nil ? nil : key
    }
    offlineOwner = previous
    plan = PlanSession(reader: previous)
    browser = Self.makeBrowser(for: selected, in: preferences, using: supplied)
    super.init()
    offline.account = self
    offline.load(offlineOwner)
    attach()
  }

  private static func makeBrowser(
    for server: ReaderServer, in preferences: UserDefaults,
    using supplied: WKWebViewConfiguration? = nil
  ) -> WKWebView {
    let configuration = supplied ?? WKWebViewConfiguration()
    if supplied == nil, server != .hosted {
      let key = "readerSession|" + server.origin
      let id = preferences.string(forKey: key).flatMap(UUID.init(uuidString:)) ?? UUID()
      preferences.set(id.uuidString, forKey: key)
      configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
    }
    configuration.allowsInlineMediaPlayback = true
    return WKWebView(frame: .zero, configuration: configuration)
  }

  private func attach() {
    let channel = AccountChannel()
    let replies = ReplyChannel()
    channel.reader = self
    replies.reader = self
    let handlers = browser.configuration.userContentController
    handlers.add(channel, name: "readingAccount")
    handlers.add(replies, name: "readingReply")
    browser.navigationDelegate = self
    browser.uiDelegate = self
    browser.scrollView.contentInsetAdjustmentBehavior = .never
    browser.scrollView.scrollsToTop = false
  }

  nonisolated static func internalPage(_ url: URL) -> Bool {
    ReaderServer.selected(in: .standard).contains(url)
  }

  func select(
    _ next: ReaderServer, checking verify: @MainActor (ReaderServer) async throws -> Void = ServerCheck.verify
  ) async throws {
    let signOut = Refusal(reason: "Sign out before changing servers.")
    guard !signedIn, !leavingOnDevice else { throw signOut }
    let previous = browser
    try await verify(next)
    try Task.checkCancellation()
    guard !signedIn, !leavingOnDevice, browser === previous else { throw signOut }
    detach()
    preferences.set(next.origin, forKey: ReaderServer.preference)
    server = next
    signedOut = false
    browser = Self.makeBrowser(for: next, in: preferences)
    attach()
    connect()
  }

  private func detach() {
    retry?.cancel()
    failures = 0
    browser.navigationDelegate = nil
    browser.uiDelegate = nil
    browser.stopLoading()
  }

  func leaveOnDevice() async {
    guard signedIn, !leavingOnDevice else { return }
    leavingOnDevice = true
    let previous = browser
    detach()
    connected(nil, leaving: true)
    browser = Self.makeBrowser(for: server, in: preferences)
    attach()
    let cookies = previous.configuration.websiteDataStore.httpCookieStore
    if let host = server.root.host() {
      for cookie in await cookies.allCookies() {
        let domain = cookie.domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))
        if host == domain || host.hasSuffix("." + domain) {
          await cookies.deleteCookie(cookie)
        }
      }
    }
    leavingOnDevice = false
    connect()
  }

  func connect() {
    guard !leavingOnDevice else { return }
    retry?.cancel()
    missingBridge = false
    failed = false
    loading = true
    browser.load(URLRequest(url: server.root.appending(path: "ios")))
  }

  func reconnect() {
    guard transport == nil else { return }
    if failed || browser.url == nil && !loading { connect() }
  }

  var signedIn: Bool { owner != nil || offlineOwner != nil }

  func ready(within limit: Duration = .seconds(15)) async throws {
    if owner == nil, signedIn, !signedOut { reconnect() }
    let end = ContinuousClock.now + limit
    while owner == nil, signedIn, !signedOut, !failed, .now < end {
      try await Task.sleep(for: .milliseconds(100))
    }
    if owner == nil { throw signedIn && !signedOut ? ReaderError.unreachable : .login }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let page = action.targetFrame?.isMainFrame == true
    let allowed = page && webView === browser && action.request.url.map(server.acceptsConnection) == true
    if page, webView === browser, !allowed {
      loading = false
      failed = true
      missingBridge = true
    }
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    guard webView === browser else { return decisionHandler(.cancel) }
    if let http = response.response as? HTTPURLResponse, response.isForMainFrame,
       http.statusCode != 200 || http.url.map(server.acceptsConnection) != true
    {
      loading = false
      failed = true
      missingBridge = http.statusCode == 404
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView === browser else { return }
    loading = false
    failed = false
    failures = 0
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    guard webView === browser, (error as NSError).code != NSURLErrorCancelled else { return }
    lost()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === browser {
      ReaderDiagnostics.shared.recordWebContentTerminated()
      lost()
    }
  }

  private func lost() {
    loading = false
    failed = true
    failures += 1
    let wait = min(60, 2 << min(failures, 5))
    retry?.cancel()
    retry = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(wait)) } catch { return }
      self?.connect()
    }
  }
}

struct AccountConnection: UIViewRepresentable {
  let reader: AccountReader
  func makeUIView(context: Context) -> WKWebView {
    return reader.browser
  }
  func updateUIView(_ uiView: WKWebView, context: Context) {}
}
