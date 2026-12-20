import Foundation
import SwiftUI

@MainActor @Observable final class LibraryThread {
  struct Exchange: Identifiable, Equatable {
    let id = UUID()
    let question: String
    var answer = ""
    var local = false
    var registration: String?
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
        details: [source?.nonEmpty, ShelfRow.length(minutes)].compactMap { $0 })
    }
  }

  private var owner: String?
  private(set) var exchanges = [Exchange]()
  private(set) var waiting: String?
  private var preview = AnswerPreview()
  var partial: String { preview.text }
  private(set) var problem: String?

  static func cited(_ answer: String) -> [String] {
    var ids = [String]()
    for match in answer.matches(of: /\]\(\/read\/([A-Za-z0-9_-]+)[^)\s]*\)/) {
      let id = String(match.1)
      if !ids.contains(id) { ids.append(id) }
    }
    return Array(ids.prefix(8))
  }

  var history: [[String: String]] {
    exchanges.filter { !$0.local }.suffix(10).flatMap {
      [
        ["role": "user", "content": $0.question],
        ["role": "assistant", "content": $0.answer.clipped(to: 12_000)],
      ]
    }
  }

  func ask(_ question: String, account: AccountReader) async {
    let question = question.trimmingCharacters(in: .whitespacesAndNewlines).clipped(to: 2000)
    guard !question.isEmpty, waiting == nil, let current = account.owner else { return }
    if owner != current { exchanges.removeAll(); owner = current }
    waiting = question
    problem = nil
    preview = AnswerPreview()
    defer {
      waiting = nil
      preview = AnswerPreview()
    }
    do {
      try AnswerSafety.checkQuestion(question)
      if account.deviceAnswers || account.plan.inUse || exchanges.last?.local == true {
        try await answerHere(question, owner: current, account: account)
        return
      }
      let reply: Reply = try await account.stream(
        "library:ask", ["question": question, "history": history]
      ) { [weak self] in
        if current == account.owner, !Task.isCancelled { self?.preview.append($0.text ?? "") }
      }
      try Task.checkCancellation()
      guard current == account.owner else { return }
      guard let text = reply.text, !text.isEmpty else {
        problem = reply.problem ?? "No answer came back. Try again."
        return
      }
      guard !preview.blocked else { throw AnswerSafety.stopped }
      try AnswerSafety.checkReply(text)
      var exchange = Exchange(question: question, answer: text)
      let ids = Self.cited(text)
      if !ids.isEmpty {
        let rows: [Cited]? = try? await account.query("citedArticles:byIds", ["ids": ids])
        try Task.checkCancellation()
        exchange.articles = (rows ?? []).map(\.row)
      }
      if current == account.owner { exchanges.append(exchange) }
    } catch {
      guard !Task.isCancelled, current == account.owner else { return }
      if error is CancellationError { return }
      if error is AnswerSafety || preview.blocked {
        problem = AnswerSafety.message
        return
      }
      if preview.received {
        problem = PlanFailure.interrupted.localizedDescription
        return
      }
      if account.deviceAnswers || account.plan.inUse || exchanges.last?.local == true {
        problem =
          error is PlanFailure
          ? error.plain : error.told("Couldn’t read your downloads. Try again.")
        return
      }
      let failure = error.told("Couldn’t reach your library. Check your connection and try again.")
      do {
        try AnswerSafety.stopIfBlocked(error)
        try await answerHere(question, owner: current, account: account)
      } catch {
        guard current == account.owner, !Task.isCancelled else { return }
        problem = error is AnswerSafety ? AnswerSafety.message : failure
      }
    }
  }

  @discardableResult private func answerHere(
    _ question: String, owner: String, account: AccountReader
  )
    async throws -> Bool
  {
    let prompt = (exchanges.last.map { String($0.question.suffix(350)) + "\n" } ?? "") + question
    let sources = try await ReadingSource.best(
      in: account.library?.stories ?? [], owner: owner, question: prompt)
    guard owner == account.owner, !Task.isCancelled else { throw CancellationError() }
    guard !sources.isEmpty else {
      problem = "I couldn’t find that in your downloads. Try a word from the piece."
      return false
    }
    let evidence = sources.map(\.evidence).joined(separator: "\n\n")
    var exchange = Exchange(question: question, local: true, articles: sources.map(\.row))
    let prior =
      exchanges.last.map {
        "Earlier question: \($0.question.prefix(300))\nEarlier answer: \($0.answer.prefix(500))\n"
      } ?? ""
    let registration = account.plan.active?.id
    let plan =
      account.plan.inUse && !account.deviceAnswers && account.plan.reader == owner
      && (exchanges.isEmpty || registration != nil && exchanges.last?.registration == registration)
    let instructions =
      Insights.instructions
      + " These are the reader’s downloaded texts. Give the title of each work you use. No links."
    let input = prior + "Excerpts:\n" + evidence + "\nQuestion: " + question
    var answer: String?
    if plan {
      do {
        answer = try await account.plan.answer(instructions: instructions, input: input) {
          [weak self] piece, _ in
          if owner == account.owner && !Task.isCancelled { self?.preview.append(piece) }
        }
        exchange.registration = registration
      } catch {
        try Task.checkCancellation()
        guard !(error is CancellationError), owner == account.owner else {
          throw CancellationError()
        }
        try AnswerSafety.stopIfBlocked(error)
        guard !preview.blocked else { throw AnswerSafety.stopped }
        guard !preview.received else { throw PlanFailure.interrupted }
        preview = AnswerPreview()
        if let failure = error as? PlanFailure, failure != .temporary {
          problem = failure.localizedDescription
        }
      }
    }
    if answer == nil, OfflineModels.shared.available {
      do {
        answer = try await Insights.localAnswer(instructions: instructions, input: input).text
      } catch {
        try AnswerSafety.stopIfBlocked(error)
      }
    }
    try Task.checkCancellation()
    guard owner == account.owner else { throw CancellationError() }
    guard !preview.blocked else { throw AnswerSafety.stopped }
    if let answer { try AnswerSafety.checkReply(answer) }
    exchange.answer =
      answer ?? "Here are the closest passages in your downloads.\n\n"
      + sources.map {
        "**" + $0.row.title + "**\n" + String($0.passage.prefix(280))
      }.joined(separator: "\n\n")
    exchanges.append(exchange)
    return true
  }
}

struct ReadingSource: Sendable {
  let row: ShelfRow
  let passage: String
  let score: Int
  var evidence: String { row.title + "\n" + row.details.joined(separator: " · ") + "\n" + passage }

  @concurrent static func best(in stories: [Story], owner: String, question: String) async throws
    -> [Self]
  {
    let ignored: Set = [
      "the", "and", "for", "was", "are", "our", "not", "you", "how", "why", "who", "did", "can",
      "had", "his", "her", "its", "out", "has", "any", "all", "unread", "what", "where", "when",
      "with", "find", "about", "something", "read", "next", "should", "from", "which", "were",
      "tell", "remember", "recently", "loved", "love", "does", "have", "this", "that",
    ]
    let words = question.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
    let terms = Set(words.filter { $0.count >= 3 }).subtracting(ignored)
    let favorites = words.contains("love") || words.contains("loved")
    let unread = words.contains("next") || words.contains("unread")
    func score(_ text: String) -> Int {
      let words = text.lowercased().split { !$0.isLetter && !$0.isNumber }
      return Set(words.lazy.map(String.init).filter { terms.contains($0) }).count
    }
    var chosen = [String: Self]()
    for item in stories where item.accountID == owner && item.scripture == nil {
      try Task.checkCancellation()
      guard let id = item.sync?.article, !item.paragraphs.isEmpty,
        !favorites || item.favorite, !unread || !item.finished
      else { continue }
      var best = 0
      var passage = item.paragraphs.first ?? ""
      if !terms.isEmpty {
        for (index, line) in item.paragraphs.enumerated() {
          if index.isMultiple(of: 64) { try Task.checkCancellation() }
          let match = score(line)
          if match > best { best = match; passage = line }
          if best == terms.count { break }
        }
        for (_, note) in item.notes.sorted(by: { $0.key < $1.key }) {
          let match = score(note)
          if match > best { best = match; passage = "Your note: " + note }
        }
      }
      let total = best + score(item.title) * 2
      guard total > 0 || (terms.isEmpty && (favorites || unread)), total > (chosen[id]?.score ?? -1)
      else { continue }
      let details = [
        item.author, item.bookPart, item.favorite ? "Loved" : nil, item.finished ? "Finished" : nil,
      ].compactMap { $0 }
      let offset = terms.sorted().compactMap {
        passage.range(of: $0, options: .caseInsensitive)?.lowerBound
      }.first
      let excerpt = DefinitionContext.window(
        passage, around: offset?.utf16Offset(in: passage) ?? 0, limit: 1200
      ).0
      chosen[id] = Self(
        row: ShelfRow(id: id, title: item.title, details: details), passage: excerpt, score: total)
    }
    return chosen.values.sorted {
      $0.score == $1.score ? $0.row.id < $1.row.id : $0.score > $1.score
    }.prefix(3).map { $0 }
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
  @Environment(\.openURL) private var openURL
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
              Problem(problem).id("problem")
            }
          }
          .frame(maxWidth: 712, alignment: .leading).padding(24).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: thread.waiting) { _, waiting in
          gently {
            if waiting != nil {
              proxy.scrollTo("waiting", anchor: .top)
            } else if let last = thread.exchanges.last, thread.problem == nil {
              proxy.scrollTo(last.id, anchor: .top)
            }
          }
        }
      }
      .onPaper()
      .safeAreaInset(edge: .bottom) { bar }
      .navigationTitle("Ask your library").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .escape { dismiss() }
      .navigationDestination(for: BookRoute.self) { book in
        BookChapters(articleID: book.id, title: book.title, open: open)
      }
      .question(
        "Couldn’t open this article",
        isPresented: Binding(
          get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
      ) {
        if opening.retriable {
          Button("Try again") { opening.again() }
        }
        Button("Cancel", role: .cancel) {}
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
        .foregroundStyle(DeskColor.ink)
      Text(
        account.deviceAnswers
          ? "Search the reading and notes you’ve downloaded. Questions stay on this device."
          : "Ask about what you saved, read, rated and noted."
      )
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
      HStack {
        if item.local { Text("From your downloads").foregroundStyle(DeskColor.pencil) }
        Spacer()
        ReadingSupport.report.frame(minHeight: 44)
      }.font(.footnote)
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
    AnswerView(text: text, lead: false, jump: { _ in }, visit: follow)
      .padding(.leading, 14)
      .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 2) }
  }

  private var bar: some View {
    HStack(spacing: 10) {
      TextField(
        "Ask about your reading", text: $draft, prompt: .quiet("Your question"),
        axis: .vertical
      )
      .lineLimit(1...4)
      .focused($typing).submitLabel(.send).onSubmit { send(draft) }
      if thread.waiting != nil {
        Button("Stop") { asking?.cancel() }.font(.subheadline).buttonStyle(RoomyButton())
      } else {
        Button("Ask") { send(draft) }.font(.subheadline.weight(.medium))
          .buttonStyle(RoomyButton())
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

  private func follow(_ url: URL) {
    guard case .article(let place) = DeskRoute(url) else {
      openURL(url)
      return
    }
    let title = thread.exchanges.flatMap(\.articles).first { $0.id == place.article }?.title
    select(place.article, title: title ?? "")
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
