import SwiftUI
import WebKit

struct WaitingPage: Identifiable {
  let url: URL
  var id: URL { url }
}

extension Library {
  func keep(page html: String, at address: URL, waiting url: URL) async throws -> Story {
    guard html.utf8.count <= 8_000_000 else { throw ReaderError.size }
    let story = try await Task.detached { try Story.extract(html, url: address) }.value
    let words = story.paragraphs.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count }
    guard words >= 25 else {
      throw StoreError(
        errorDescription:
          "There isn’t an article on this page yet. Wait for it to appear, then save it.")
    }
    try add(story)
    if pending.contains(url), !loading.contains(url) { try dismiss(url) }
    return stories.first { $0.accountID == nil && $0.url?.secured == address } ?? story
  }
}

struct PageSave: View {
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  let url: URL
  var saved: (Story) -> Void = { _ in }
  @State private var page = WebPage()
  @State private var saving = false
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      WebView(page)
        .overlay(alignment: .top) {
          if page.isLoading {
            ProgressView(value: page.estimatedProgress).accessibilityLabel("Loading page")
          }
        }
        .navigationTitle(url.host() ?? "Web page").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") {
              saving = true
              Task {
                await save()
                saving = false
              }
            }.disabled(saving || page.isLoading || page.url == nil)
          }
        }
        .safeAreaInset(edge: .bottom) {
          Text("When you can see the article, tap Save to read it offline.")
            .font(.footnote).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(12).background(.bar)
        }
        .alert(
          "This page wasn’t saved",
          isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
        ) {
          Button("OK", role: .cancel) {}
        } message: {
          Text(failure ?? "")
        }
    }
    .task { page.load(URLRequest(url: url.secured)) }
  }

  private func save() async {
    do {
      let html =
        try await page.callJavaScript(
          "return document.documentElement.outerHTML", contentWorld: .defaultClient) as? String
      guard let html else { throw ReaderError.empty }
      let current = page.url.flatMap { $0.isArticle ? $0.secured : nil }
      let story = try await library.keep(
        page: html, at: current ?? url.secured, waiting: url)
      dismiss()
      saved(story)
    } catch { failure = error.localizedDescription }
  }
}
