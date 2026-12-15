import Foundation
import WebKit

@MainActor private final class ArticleGate: WebPage.NavigationDeciding {
  private(set) var served = false
  private var address: URL?

  func decidePolicy(
    for action: WebPage.NavigationAction, preferences: inout WebPage.NavigationPreferences
  ) async -> WKNavigationActionPolicy {
    guard !action.shouldPerformDownload else { return .cancel }
    guard action.target?.isMainFrame == true else { return .allow }
    guard let url = action.request.url, url.isArticle else { return .cancel }
    address = url
    return .allow
  }

  func decidePolicy(for response: WebPage.NavigationResponse) async -> WKNavigationResponsePolicy {
    if response.response.url == address {
      let status = (response.response as? HTTPURLResponse)?.statusCode ?? 0
      served = (200..<300).contains(status)
    }
    return response.canShowMimeType ? .allow : .cancel
  }
}

@MainActor @Observable final class ArticlePage {
  nonisolated static let limit = 8_000_000
  let page: WebPage
  private(set) var failed = false
  @ObservationIgnored private let gate = ArticleGate()

  init() {
    var settings = WebPage.Configuration()
    settings.websiteDataStore = .nonPersistent()
    page = WebPage(configuration: settings, navigationDecider: gate)
  }

  func source() async throws -> String {
    guard let extensionURL = Bundle.main.builtInPlugInsURL else { throw ReaderError.empty }
    let script = try String(
      contentsOf: extensionURL.appending(path: "Save.appex/SharePage.js"), encoding: .utf8)
    let html =
      try await page.callJavaScript(
        script + """
          ; return await new Promise((resolve) =>
            ExtensionPreprocessingJS.run({completionFunction: data => resolve(data.html ?? null)}));
          """, contentWorld: .defaultClient) as? String
    guard let html else { throw ReaderError.empty }
    guard html.utf8.count <= Self.limit else { throw ReaderError.size }
    return html
  }

  func article(_ url: URL, within time: Duration) async throws -> String? {
    failed = false
    let arrival = page.load(URLRequest(url: url.secured))
    let watch = Task {
      do { for try await _ in arrival {} } catch {
        if !Task.isCancelled, page.url == nil || !gate.served { failed = true }
      }
    }
    defer { watch.cancel() }
    let end = ContinuousClock.now + time
    var last = 0
    while ContinuousClock.now < end {
      try await Task.sleep(for: .milliseconds(500))
      guard gate.served, let html = try? await source() else { continue }
      let count = await Task.detached {
        (try? Story.extract(html, url: url.secured))?.wordCount ?? 0
      }.value
      if count >= Story.fewestWords, count == last { return html }
      last = count
    }
    return nil
  }

  static func read(_ url: URL) async throws -> String? {
    let browser = ArticlePage()
    defer { browser.page.stopLoading() }
    return try await browser.article(url, within: .seconds(25))
  }
}

extension Story {
  static let fewestWords = 25

  var wordCount: Int {
    paragraphs.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count }
  }

  static func collect(
    _ url: URL, direct: (URL) async throws -> Story = Story.download,
    browser: (URL) async throws -> String? = ArticlePage.read
  ) async throws -> Story {
    do { return try await direct(url) } catch let refusal as ReaderError
      where refusal == .blocked || refusal == .empty
    {
      guard let html = try await browser(url) else { throw refusal }
      let article = try await Task.detached { try extract(html, url: url.secured) }.value
      guard article.wordCount >= Story.fewestWords else { throw refusal }
      return article
    }
  }
}
