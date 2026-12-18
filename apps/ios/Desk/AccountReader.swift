import SwiftUI
import WebKit

@MainActor @Observable final class AccountReader: NSObject, WKNavigationDelegate, WKUIDelegate {
  nonisolated static var root: URL { ReaderServer.selected(in: .standard).root }
  nonisolated static var connection: URL { root.appending(path: "ios") }
  private(set) var server: ReaderServer
  let browser: WKWebView
  var preferenceRevision = 0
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
  var failed = false
  private(set) var missingBridge = false
  var loading = false

  init(configuration supplied: WKWebViewConfiguration? = nil, preferences: UserDefaults = .standard)
  {
    let configuration = supplied ?? WKWebViewConfiguration()
    self.preferences = preferences
    server = ReaderServer.selected(in: preferences)
    measuringSince = preferences.dictionary(forKey: "measuringSince") as? [String: Date] ?? [:]
    offline = OfflineLibrary(preferences: preferences)
    let previous = preferences.string(forKey: "downloadOwner")
    offlineOwner = previous
    plan = PlanSession(reader: previous)
    configuration.allowsInlineMediaPlayback = true
    let channel = AccountChannel()
    let replies = ReplyChannel()
    configuration.userContentController.add(channel, name: "readingAccount")
    configuration.userContentController.add(replies, name: "readingReply")
    browser = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    offline.account = self
    offline.load(offlineOwner)
    channel.reader = self
    replies.reader = self
    browser.navigationDelegate = self
    browser.uiDelegate = self
    browser.scrollView.contentInsetAdjustmentBehavior = .never
  }

  nonisolated static func internalPage(_ url: URL) -> Bool {
    ReaderServer.selected(in: .standard).contains(url)
  }

  func select(_ next: ReaderServer) -> Bool {
    guard !signedIn else { return false }
    browser.stopLoading()
    preferences.set(next.origin, forKey: ReaderServer.preference)
    server = next
    connect()
    return true
  }

  func connect() {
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
    let allowed = action.request.url.map {
      $0.path == "/ios" && server.contains($0)
    }
    decisionHandler(page && allowed == true ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if let http = response.response as? HTTPURLResponse,
      response.isForMainFrame, !(200..<300).contains(http.statusCode)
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
    loading = false
    failed = false
    failures = 0
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    guard (error as NSError).code != NSURLErrorCancelled else { return }
    lost()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { lost() }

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
