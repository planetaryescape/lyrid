import Foundation
import SwiftUI

@MainActor @Observable final class LibraryThread {
  struct Exchange: Identifiable, Equatable {
    let id = UUID()
    let question: String
    var answer = ""
    var articles = [ShelfRow]()
  }

  private struct Reply: Decodable {
    var text: String?
    var problem: String?
  }

  struct Cited: Decodable {
    let articleId: String
    let title: String
    let source: String?
    let minutes: Double?

    var row: ShelfRow {
      ShelfRow(
        id: articleId, title: title,
        details: [source, ShelfRow.length(minutes)].compactMap { $0 })
    }
  }

  private(set) var exchanges = [Exchange]()
  private(set) var waiting: String?
  private(set) var partial = ""
  private(set) var problem: String?

  static func cited(_ answer: String) -> [String] {
    var ids = [String]()
    for match in answer.matches(of: /\]\(\/read\/([A-Za-z0-9_-]+)[^)\s]*\)/) {
      let id = String(match.1)
      if !ids.contains(id) { ids.append(id) }
    }
    return Array(ids.prefix(8))
  }

  static func styled(_ answer: String) -> AttributedString {
    let text = answer.replacing(/(?m)^\s*[-*]\s+/, with: "•  ")
    return
      (try? AttributedString(
        markdown: text,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
  }

  var history: [[String: String]] {
    exchanges.suffix(10).flatMap {
      [
        ["role": "user", "content": $0.question],
        ["role": "assistant", "content": $0.answer.clipped(to: 12_000)],
      ]
    }
  }

  func ask(_ question: String, account: AccountReader) async {
    let question = question.trimmingCharacters(in: .whitespacesAndNewlines).clipped(to: 2000)
    guard !question.isEmpty, waiting == nil else { return }
    waiting = question
    problem = nil
    partial = ""
    defer {
      waiting = nil
      partial = ""
    }
    do {
      let reply: Reply = try await account.stream(
        "library:ask", ["question": question, "history": history]
      ) { [weak self] in self?.partial += $0.text ?? "" }
      try Task.checkCancellation()
      guard let text = reply.text, !text.isEmpty else {
        problem = reply.problem ?? "No answer came back. Try again."
        return
      }
      var exchange = Exchange(question: question, answer: text)
      let ids = Self.cited(text)
      if !ids.isEmpty {
        let rows: [Cited]? = try? await account.query("citedArticles:byIds", ["ids": ids])
        try Task.checkCancellation()
        exchange.articles = (rows ?? []).map(\.row)
      }
      exchanges.append(exchange)
    } catch {
      if !Task.isCancelled {
        problem = "Couldn’t reach your librarian. Check your connection and try again."
      }
    }
  }
}

extension String {
  func clipped(to limit: Int) -> String {
    guard utf16.count > limit else { return self }
    var end = utf16.index(startIndex, offsetBy: limit)
    while String.Index(end, within: self) == nil { end = utf16.index(before: end) }
    return String(self[..<end])
  }
}

struct LibraryAsk: View {
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  let open: (Story) -> Void
  @State private var thread = LibraryThread()
  @State private var draft = ""
  @State private var asking: Task<Void, Never>?
  @State private var opening = StoryOpening()
  @State private var path = [BookRoute]()
  @FocusState private var typing: Bool

  private static let starters = [
    "What did I love recently?", "What should I read next, and why?",
    "Help me find something I half remember",
  ]

  var body: some View {
    NavigationStack(path: $path) {
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 28) {
            if thread.exchanges.isEmpty && thread.waiting == nil { introduction }
            ForEach(thread.exchanges) { exchange($0).id($0.id) }
            if let question = thread.waiting {
              VStack(alignment: .leading, spacing: 12) {
                Text(question).font(.system(.title3, design: .serif))
                if thread.partial.isEmpty {
                  ProgressView("Looking through your library").font(.subheadline)
                } else {
                  answer(thread.partial)
                }
              }.id("waiting")
            }
            if let problem = thread.problem {
              Text(problem).font(.subheadline).foregroundStyle(DeskColor.pencil).id("problem")
            }
          }
          .frame(maxWidth: 712, alignment: .leading).padding(24).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: thread.waiting) { _, waiting in
          withAnimation {
            if waiting != nil {
              proxy.scrollTo("waiting", anchor: .top)
            } else if let last = thread.exchanges.last, thread.problem == nil {
              proxy.scrollTo(last.id, anchor: .top)
            }
          }
        }
      }
      .background(DeskColor.page.ignoresSafeArea())
      .safeAreaInset(edge: .bottom) { bar }
      .navigationTitle("Ask your library").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .navigationDestination(for: BookRoute.self) { book in
        BookChapters(articleID: book.id, title: book.title, open: open)
      }
      .environment(
        \.openURL,
        OpenURLAction { url in
          guard url.host() == nil, url.path.hasPrefix("/read/") else { return .systemAction }
          let id = url.lastPathComponent
          let title = thread.exchanges.flatMap(\.articles).first { $0.id == id }?.title ?? ""
          select(id, title: title)
          return .handled
        })
      .alert(
        "Couldn’t open this article",
        isPresented: Binding(
          get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
      ) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(opening.failure ?? "")
      }
    }
    .onDisappear {
      asking?.cancel()
      opening.cancel()
    }
  }

  private var introduction: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text("What are you looking for?")
        .font(.system(.largeTitle, design: .serif, weight: .light))
      Text("Your librarian knows what you saved, read, rated and noted.")
        .font(.subheadline).foregroundStyle(DeskColor.pencil)
      ForEach(Self.starters, id: \.self) { starter in
        Button(starter) { send(starter) }.buttonStyle(DeskButton())
      }
    }
  }

  private func exchange(_ item: LibraryThread.Exchange) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(item.question).font(.system(.title3, design: .serif))
        .accessibilityAddTraits(.isHeader)
      answer(item.answer)
      ForEach(item.articles) { row in
        Button {
          select(row.id, title: row.title)
        } label: {
          HStack {
            VStack(alignment: .leading, spacing: 4) {
              Text(row.title).font(.system(.body, design: .serif, weight: .semibold))
              if !row.details.isEmpty {
                Text(row.details.joined(separator: " · ")).font(.footnote)
                  .foregroundStyle(DeskColor.muted)
              }
            }
            Spacer()
            if opening.active == row.id { ProgressView() }
          }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
    }
  }

  private func answer(_ text: String) -> some View {
    Text(LibraryThread.styled(text)).lineSpacing(5).textSelection(.enabled)
      .padding(.leading, 14)
      .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 2) }
  }

  private var bar: some View {
    HStack(spacing: 10) {
      TextField("Ask about your reading", text: $draft, axis: .vertical).lineLimit(1...4)
        .focused($typing).submitLabel(.send).onSubmit { send(draft) }
      if thread.waiting != nil {
        Button("Stop") { asking?.cancel() }.font(.subheadline)
      } else {
        Button("Ask") { send(draft) }.font(.subheadline.weight(.medium))
          .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(.horizontal, 16).frame(minHeight: 50)
    .background(DeskColor.surface, in: .rect(cornerRadius: 10))
    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
    .padding(.horizontal, 24).padding(.bottom, 10)
  }

  private func send(_ question: String) {
    guard thread.waiting == nil else { return }
    Feedback.shared.tap()
    typing = false
    draft = ""
    asking = Task {
      await thread.ask(question, account: account)
      if thread.problem != nil && draft.isEmpty { draft = question }
    }
  }

  private func select(_ id: String, title: String) {
    let copies = OfflineCopies(library.stories)
    guard copies.chapters(of: id).isEmpty else {
      opening.cancel()
      path.append(BookRoute(id: id, title: title))
      return
    }
    opening.begin(id) {
      if copies.copy(of: id, unit: nil) == nil {
        let lookup: BookLookup = try await account.query("books:get", ["articleId": id])
        try Task.checkCancellation()
        if lookup.book != nil {
          path.append(BookRoute(id: id, title: title))
          return
        }
      }
      try await AccountCopy.open(
        id, signedIn: account.owner != nil, stories: library.stories,
        read: { try await account.readArticle($0, unit: $1) }, show: open)
    }
  }
}
