import SwiftUI
import WebKit

struct WaitingPage: Identifiable {
  let url: URL
  var id: URL { url }
}

extension Library {
  func keep(page html: String, at address: URL, waiting url: URL) async throws -> Story {
    guard html.utf8.count <= ArticlePage.limit else { throw ReaderError.size }
    let story = try await Task.detached { try Story.extract(html, url: address) }.value
    guard story.wordCount >= Story.fewestWords else {
      throw StoreError(
        errorDescription:
          "There isn’t an article on this page yet. Wait for it to appear, then save it.")
    }
    try add(story)
    if pending.contains(url), !loading.contains(url) { try dismiss(url) }
    return stories.first { $0.accountID == nil && $0.url?.secured == address } ?? story
  }
}

extension Library {
  func receivePages(from inbox: PDFInbox = SharedPage.inbox) async {
    guard let waiting = try? await Task.detached(operation: { try inbox.pending() }).value
    else { return }
    for item in waiting {
      if let page = try? await Task.detached(operation: { try inbox.page(item) }).value {
        _ = try? await keep(page: page.html, at: page.url.secured, waiting: page.url)
      }
      try? await Task.detached { try inbox.remove(item) }.value
    }
  }
}

struct PageSave: View {
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  let url: URL
  var saved: (Story) -> Void = { _ in }
  @State private var browser = ArticlePage()
  @State private var saving = false
  @State private var failure: String?
  @State private var attempt = 0
  @State private var stopped = false

  private var page: WebPage { browser.page }

  var body: some View {
    NavigationStack {
      WebView(page)
        .overlay(alignment: .top) {
          if page.isLoading {
            ProgressView(value: page.estimatedProgress).accessibilityLabel("Loading page")
          }
        }
        .overlay {
          if browser.failed && !page.isLoading {
            PaperBlank {
              Label("This page didn’t open", systemImage: "wifi.slash")
            } description: {
              Text("Check your connection, then try again.")
            } actions: {
              Button("Try again") { attempt += 1 }.buttonStyle(DeskButton())
            }
            .background(DeskColor.page)
          }
        }
        .navigationTitle(url.host() ?? "Web page").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") {
              Task {
                do { await save(try await browser.source()) } catch {
                  failure = error.plain
                }
              }
            }.disabled(saving || page.isLoading || page.url == nil)
          }
        }
        .escape { if !saving { dismiss() } }
        .safeAreaInset(edge: .bottom) {
          Text(
            stopped
              ? "Marginalia didn’t find an article here. Choose Save to keep what you see."
              : "Marginalia saves this as soon as the article appears."
          )
          .font(.footnote).multilineTextAlignment(.center)
          .frame(maxWidth: .infinity).padding(12).background(DeskColor.surface)
        }
        .question(
          "This page wasn’t saved",
          isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
        ) {
          Button("OK", role: .cancel) {}
        } message: {
          Text(failure ?? "")
        }
    }
    .task(id: attempt) {
      stopped = false
      let found = try? await browser.article(url, within: .seconds(600))
      guard !Task.isCancelled else { return }
      guard let html = found else {
        stopped = true
        return
      }
      await save(html)
    }
  }

  private func save(_ html: String) async {
    guard !saving else { return }
    saving = true
    defer { saving = false }
    do {
      let current = page.url.flatMap { $0.isArticle ? $0.secured : nil }
      let story = try await library.keep(
        page: html, at: current ?? url.secured, waiting: url)
      dismiss()
      saved(story)
    } catch { failure = error.plain }
  }
}
