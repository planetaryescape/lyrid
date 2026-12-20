import Foundation
import WebKit

@MainActor final class ServerCheck: NSObject, WKNavigationDelegate {
  static let missing = Refusal(
    reason: "This site didn’t open Marginalia for iPhone and iPad. Check the address or update the web app."
  )
  private let server: ReaderServer
  private var problem: Error?

  init(_ server: ReaderServer) {
    self.server = server
  }

  static func verify(_ server: ReaderServer) async throws {
    let check = ServerCheck(server)
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController.add(AccountChannel(), name: "readingAccount")
    let page = WKWebView(frame: .zero, configuration: configuration)
    page.navigationDelegate = check
    page.load(URLRequest(url: server.root.appending(path: "ios")))
    defer { page.stopLoading() }
    for _ in 0..<150 {
      try await Task.sleep(for: .milliseconds(100))
      if let problem = check.problem { throw problem }
      if !page.isLoading, await ready(page, for: server) { return }
    }
    if page.isLoading { throw ReaderError.unreachable }
    throw missing
  }

  static func ready(_ page: WKWebView, for server: ReaderServer) async -> Bool {
    guard let url = page.url, server.acceptsConnection(url) else { return false }
    let script = """
      location.origin === expectedOrigin && location.pathname === '/ios' &&
        (typeof window.marginaliaGuest === 'function' ||
          typeof window.marginaliaReader === 'function' || window.marginaliaRefused === true)
      """
    let result = try? await page.callAsyncJavaScript(
      "return " + script, arguments: ["expectedOrigin": server.origin], in: nil, contentWorld: .page)
    return result as? Bool == true
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard action.targetFrame?.isMainFrame == true, let url = action.request.url,
      server.acceptsConnection(url)
    else {
      problem = Self.missing
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    guard response.isForMainFrame, let http = response.response as? HTTPURLResponse,
      http.statusCode == 200, let url = http.url, server.acceptsConnection(url)
    else {
      problem = Self.missing
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if problem == nil { problem = ReaderError.unreachable }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if problem == nil { problem = ReaderError.unreachable }
  }
}
