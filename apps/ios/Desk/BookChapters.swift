import SwiftUI

struct AccountBook: Decodable {
  struct Unit: Decodable {
    let title: String
    let minutes: Double
  }
  let outline: [Unit]
  let summaries: [String?]
  let finishedThrough: Double
  let nextUnit: Double
}

struct BookLookup: Decodable {
  let book: AccountBook?

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    book = container.decodeNil() ? nil : try container.decode(AccountBook.self)
  }
}

struct Chapter: Identifiable, Equatable {
  let id: Int
  let title: String
  var summary: String?
  var details: [String] = []
  var downloaded = false

  static func list(_ book: AccountBook?, copies: [Int: Story]) -> [Chapter] {
    guard let book else {
      return copies.sorted { $0.key < $1.key }.map { index, story in
        Chapter(id: index, title: named(story.bookPart, index), downloaded: true)
      }
    }
    return book.outline.indices.map { index in
      let unit = book.outline[index]
      let name = named(unit.title, index)
      let continued =
        index > 0 && !unit.title.isEmpty && book.outline[index - 1].title == unit.title
      return Chapter(
        id: index, title: continued ? name + " (continued)" : name,
        summary: book.summaries.indices.contains(index) ? book.summaries[index] : nil,
        details: [
          ShelfRow.length(unit.minutes), Double(index) <= book.finishedThrough ? "Read" : nil,
        ].compactMap { $0 },
        downloaded: copies[index] != nil)
    }
  }

  private static func named(_ title: String?, _ index: Int) -> String {
    guard let title, !title.isEmpty else { return "Part \(index + 1)" }
    return title
  }
}

struct BookChapters: View {
  @Environment(AccountReader.self) var account
  @Environment(Library.self) var library
  private let articleID: String
  private let title: String?
  private let open: (Story) -> Void
  @State private var book: AccountBook?
  @State private var missing = false
  @State private var failure: String?
  @State private var loading = false
  @State private var attempt = 0
  @State private var opening = StoryOpening()
  private let downloads = BookDownloads.shared

  init(articleID: String, title: String? = nil, open: @escaping (Story) -> Void) {
    self.articleID = OfflineCopies.part(articleID).article
    self.title = title
    self.open = open
  }

  private struct Request: Equatable {
    let owner: String?
    let attempt: Int
  }

  var body: some View {
    let copies = OfflineCopies(library.stories).chapters(of: articleID)
    let chapters = Chapter.list(book, copies: copies)
    PaperList {
      if let failure {
        RetryRow(message: failure) { attempt += 1 }
      } else if account.owner == nil {
        Text(
          copies.isEmpty
            ? "The chapters need your account."
            : "Your account isn’t connected. You can read the chapters on this device."
        ).foregroundStyle(DeskColor.muted)
        if account.away {
          Button("Try again") { account.reconnect() }.buttonStyle(DeskButton())
        } else {
          SignInButton()
        }
      } else if missing {
        Text("This book isn’t in your account.").foregroundStyle(DeskColor.muted)
      }
      if let book, !chapters.isEmpty {
        Section {
          resume(book, chapters)
          if let owner = account.owner { download(chapters, owner: owner) }
        }
      }
      if !chapters.isEmpty {
        Section(book == nil ? "On this device" : "Chapters") {
          ForEach(chapters) { row($0) }
        }
      }
      if loading && book == nil {
        ProgressView("Loading chapters").frame(maxWidth: .infinity).listRowSeparator(.hidden)
      }
    }
    .navigationTitle(title ?? copies.values.first?.title ?? "Chapters")
    .navigationBarTitleDisplayMode(.inline)
    .refreshable { await Task { await load() }.value }
    .task(id: Request(owner: account.owner, attempt: attempt)) { await load() }
    .onDisappear { opening.cancel() }
    .question(
      "Couldn’t open this chapter",
      isPresented: Binding(
        get: { opening.failure != nil }, set: { if !$0 { opening.failure = nil } })
    ) {
      if let copy = opening.failedID.flatMap({ Int($0) }).flatMap({ copies[$0] }) {
        Button("Read download") { open(copy) }
      }
      if opening.retriable {
        Button("Try again") { opening.again() }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(opening.failure ?? "")
    }
  }

  @ViewBuilder private func resume(_ book: AccountBook, _ chapters: [Chapter]) -> some View {
    let next = Int(book.nextUnit)
    if let chapter = chapters.first(where: { $0.id == next }) {
      Button {
        read(chapter)
      } label: {
        VStack(alignment: .leading, spacing: 4) {
          Text(next == 0 ? "Start reading" : "Continue reading").font(.subheadline)
            .foregroundStyle(DeskColor.muted)
          Text(chapter.title).font(.system(.title2, design: .serif, weight: .semibold))
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }.buttonStyle(.plain)
    }
  }

  @ViewBuilder private func download(_ chapters: [Chapter], owner: String) -> some View {
    let remaining = chapters.filter { !$0.downloaded }.map(\.id)
    if let job = downloads.jobs[articleID], job.running {
      HStack(spacing: 16) {
        ProgressView(value: Double(job.done), total: Double(job.units.count)) {
          Text("Downloading \(min(job.done + 1, job.units.count)) of \(job.units.count)")
            .monospacedDigit()
        }
        Button("Cancel") { downloads.cancel(articleID) }.buttonStyle(DeskButton())
      }
    } else if remaining.isEmpty {
      Label("Whole book available offline", systemImage: "checkmark.circle")
        .foregroundStyle(DeskColor.muted)
    } else {
      if let job = downloads.jobs[articleID] {
        if let failure = job.failure {
          Text(failure).font(.footnote).foregroundStyle(DeskColor.muted)
        } else if !job.skipped.isEmpty {
          Text(
            job.skipped.count == 1
              ? "1 chapter has no text to download."
              : "\(job.skipped.count) chapters have no text to download."
          ).font(.footnote).foregroundStyle(DeskColor.muted)
        }
      }
      Button(
        remaining.count == chapters.count
          ? "Download whole book" : "Download remaining chapters (\(remaining.count))",
        systemImage: "arrow.down.circle"
      ) { save(remaining, owner: owner) }
    }
  }

  private func row(_ chapter: Chapter) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Button {
        read(chapter)
      } label: {
        VStack(alignment: .leading, spacing: 4) {
          Text(chapter.title).font(.system(.headline, design: .serif))
          if let summary = chapter.summary {
            Text(summary).font(.subheadline).foregroundStyle(DeskColor.muted).lineLimit(3)
          }
          if !chapter.details.isEmpty {
            Text(chapter.details.joined(separator: " · ")).font(.footnote)
              .foregroundStyle(DeskColor.muted)
          }
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }.buttonStyle(.plain)
      status(chapter)
    }.padding(.vertical, 4)
  }

  @ViewBuilder private func status(_ chapter: Chapter) -> some View {
    let job = downloads.jobs[articleID]
    if opening.active == String(chapter.id) {
      ProgressView().accessibilityLabel("Opening")
    } else if chapter.downloaded {
      Image(systemName: "checkmark.circle").foregroundStyle(DeskColor.muted)
        .accessibilityLabel("Available offline")
    } else if job?.current == chapter.id {
      ProgressView().accessibilityLabel("Downloading")
    } else if job?.waiting.contains(chapter.id) == true {
      Image(systemName: "clock").foregroundStyle(DeskColor.muted)
        .accessibilityLabel("Waiting to download")
    } else if let owner = account.owner {
      Button("Download \(chapter.title)", systemImage: "arrow.down.circle") {
        save([chapter.id], owner: owner)
      }.buttonStyle(RoomyIcon())
    }
  }

  private func read(_ chapter: Chapter) {
    opening.begin(String(chapter.id)) {
      try await AccountCopy.open(
        articleID, unit: chapter.id, signedIn: account.owner != nil, stories: library.stories,
        read: { try await account.readArticle($0, unit: $1) }, show: open)
    }
  }

  private func save(_ units: [Int], owner: String) {
    let account = account
    let articleID = articleID
    downloads.start(articleID, units: units, owner: owner, signedIn: { account.owner }) { unit in
      _ = try await account.readArticle(articleID, unit: unit)
    }
  }

  private func load() async {
    book = nil
    missing = false
    guard account.owner != nil else {
      failure = nil
      return
    }
    loading = true
    failure = nil
    defer { loading = false }
    do {
      let result: BookLookup = try await account.query("books:get", ["articleId": articleID])
      try Task.checkCancellation()
      book = result.book
      missing = result.book == nil
    } catch {
      if !Task.isCancelled { failure = error.plain }
    }
  }
}

struct RetryRow: View {
  let message: String
  let retry: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Problem(message)
      Button("Try again", action: retry).buttonStyle(DeskButton())
    }.padding(.vertical, 4)
  }
}
