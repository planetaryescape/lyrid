import AuthenticationServices
import WebKit
import XCTest

@testable import Marginalia

@MainActor final class LiveAccountTests: XCTestCase {
  func testHiddenBrowserReadsASiteThatRefusesDownloads() async throws {
    guard
      let address = ProcessInfo.processInfo.environment["MARGINALIA_ARTICLE_URL"].flatMap(URL.init)
    else { throw XCTSkip("Set MARGINALIA_ARTICLE_URL") }
    let began = ContinuousClock.now
    let story = try await Story.collect(address)
    print("Read “\(story.title)”, \(story.wordCount) words, in \(ContinuousClock.now - began)")
    XCTAssertGreaterThan(story.wordCount, 300)
  }

  func testTheSignInBrowserReturnsThroughLoopback() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_LIVE_CHECK"] == "1")
    let callback = ChatGPTCallback()
    defer { callback.close() }
    let address = try await callback.open()
    let url = try XCTUnwrap(URL(string: address.absoluteString + "?code=one&state=two"))
    let window = Anchor()
    var session: ASWebAuthenticationSession?
    defer { session?.cancel() }
    let reply = try await withCheckedThrowingContinuation {
      (done: CheckedContinuation<URL, Error>) in
      let made = ASWebAuthenticationSession(
        url: url, callback: .customScheme(ChatGPTCallback.scheme)
      ) { url, error in
        if let url {
          done.resume(returning: url)
        } else {
          done.resume(throwing: error ?? ReaderError.service)
        }
      }
      made.prefersEphemeralWebBrowserSession = true
      made.presentationContextProvider = window
      session = made
      if !made.start() { print("The sign-in browser did not start") }
    }
    XCTAssertEqual(reply.absoluteString, "marginalia-chatgpt://callback?code=one&state=two")
  }

  func testServerCheckRecognisesAnInstalledReader() async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_LIVE_CHECK"] == "1")
    try await ServerCheck.verify(.hosted)
  }

  func testFreshInstallReachesSignIn() async throws {
    try await checkSignIn(previous: nil)
  }

  func testExpiredSessionReachesSignInAndKeepsDownloads() async throws {
    try await checkSignIn(previous: "previous")
  }

  private func checkSignIn(previous: String?) async throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["MARGINALIA_LIVE_CHECK"] == "1")
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.addUserScript(
      WKUserScript(
        source: """
          window.failures = [];
          window.addEventListener('error', event => window.failures.push(String(event.message).slice(0, 140)));
          const report = console.error;
          console.error = (...items) => {window.failures.push(String(items[0]).slice(0, 140));report(...items)};
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(previous, forKey: "downloadOwner")
    let reader = AccountReader(configuration: config, preferences: defaults)
    let browser = reader.browser
    reader.connect()
    for _ in 0..<80 {
      try await Task.sleep(for: .milliseconds(300))
      let ready = try? await browser.evaluateJavaScript("typeof window.marginaliaGuest") as? String
      if ready == "function" && reader.signedOut {
        XCTAssertNil(reader.owner)
        XCTAssertEqual(reader.offlineOwner, previous)
        XCTAssertEqual(defaults.string(forKey: "downloadOwner"), previous)
        let offer: PasskeyOffer = try await reader.auth("/passkey/generate-authenticate-options")
        XCTAssertEqual(offer.rpId, "reader.bhekani.com")
        XCTAssertFalse(offer.challenge.isEmpty)
        return
      }
    }
    let failures = try? await browser.evaluateJavaScript("window.failures")
    XCTFail("The account page did not answer. \(String(describing: failures))")
  }
}

@MainActor private final class Anchor: NSObject, ASWebAuthenticationPresentationContextProviding {
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
    return scene.keyWindow ?? ASPresentationAnchor(windowScene: scene)
  }
}
