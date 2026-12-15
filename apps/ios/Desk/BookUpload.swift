import CryptoKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable final class BookUpload: Identifiable {
  enum Stage: Equatable {
    case review
    case sending
    case reading(String)
    case ready(article: String, title: String)
    case failed(String)
  }

  private struct Receipt: Decodable {
    let ok: Bool
    let importId: String?
    let error: String?
  }

  private struct Stored: Decodable { let storageId: String }

  struct Progress: Decodable, Equatable {
    let _id: String
    let status: String
    let step: String
    var units: Double?
    var articleId: String?
    var title: String?
    var failure: String?
  }

  enum Kind: String {
    case epub, pdf

    var megabytes: Int { self == .epub ? 32 : 60 }
    var mime: String { self == .epub ? "application/epub+zip" : "application/pdf" }
    var noun: String { self == .epub ? "book" : "PDF" }
    var start: String { self == .epub ? "Reading the chapters" : "Reading the pages" }
  }

  let file: URL
  let kind: Kind
  private(set) var parted = true
  private(set) var stage = Stage.review
  private var recipient: String?
  @ObservationIgnored private var ticket: (owner: String, id: String)?
  @ObservationIgnored private var task: Task<Void, Never>?
  @ObservationIgnored private let post: (URLRequest, Data) async throws -> (Data, URLResponse)
  @ObservationIgnored private let pause: Duration

  init(
    file: URL, pause: Duration = .seconds(2),
    post: @escaping (URLRequest, Data) async throws -> (Data, URLResponse) = {
      try await URLSession.shared.upload(for: $0, from: $1)
    }
  ) {
    self.file = file
    kind = Self.isBook(file) ? .epub : .pdf
    self.pause = pause
    self.post = post
  }

  static func isBook(_ url: URL) -> Bool { url.pathExtension.lowercased() == "epub" }

  func explain(_ failure: String?) -> String {
    guard kind == .pdf else { return Self.explain(failure) }
    let copy = ImportCopy.failure(failure, epub: false)
    return [copy.sentence, copy.detail].compactMap { $0 }.joined(separator: " ")
  }

  static func explain(_ failure: String?) -> String {
    switch failure {
    case "protected":
      "This book is protected, so Marginalia can’t read it. Choose a copy without DRM."
    case "not_epub": "This file isn’t a valid EPUB."
    case "too_long": "This book is larger or more complex than Marginalia can read."
    case "too_slow": "This book took too long to read. Try again."
    case "empty": "Marginalia found no text in this book."
    default: "Marginalia couldn’t open this book. The file may be damaged."
    }
  }

  func start(with account: AccountReader) {
    guard task == nil else { return }
    guard let reader = account.owner ?? account.offlineOwner, !account.signedOut else {
      stage = .review
      return
    }
    if stage != .review, reader != recipient {
      stage = .review
      return
    }
    recipient = reader
    stage = .sending
    task = Task {
      do { try await run(account) } catch {
        stage = .failed(error.plain)
      }
      task = nil
    }
  }

  func run(_ account: AccountReader) async throws {
    let expected = recipient ?? account.owner ?? account.offlineOwner
    if account.signedIn { try await account.ready() }
    guard let owner = account.owner, owner == expected else {
      throw StoreError(
        errorDescription: "Sign in first. Your account prepares the \(kind.noun) for reading.")
    }
    if let ticket, ticket.owner == owner {
      stage = .reading(kind.start)
      try await follow(ticket.id, owner, account)
      return
    }
    let (file, kind) = (file, kind)
    let (data, digest) = try await Task.detached { try Self.read(file, kind) }.value
    guard account.owner == owner else { throw ReaderError.login }
    let address: String = try await account.mutate(
      "documentImports:generateUploadUrl",
      ["sha256": digest, "size": data.count, "format": kind.rawValue])
    guard let url = URL(string: address), url.scheme == "https" else { throw ReaderError.service }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue(kind.mime, forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 300
    let (body, response) = try await post(request, data)
    guard let code = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else {
      throw StoreError(errorDescription: "The upload didn’t finish. Try again.")
    }
    let stored = try JSONDecoder().decode(Stored.self, from: body)
    guard account.owner == owner else { throw ReaderError.login }
    let receipt: Receipt = try await account.mutate(
      "documentImports:start",
      [
        "storageId": stored.storageId, "fileName": file.lastPathComponent,
        "format": kind.rawValue,
      ])
    guard receipt.ok, let id = receipt.importId else {
      throw StoreError(errorDescription: receipt.error ?? "The upload didn’t finish. Try again.")
    }
    ticket = (owner, id)
    stage = .reading(kind.start)
    try await follow(id, owner, account)
  }

  private func follow(_ id: String, _ owner: String, _ account: AccountReader) async throws {
    var misses = 0
    for _ in 0..<400 {
      try await Task.sleep(for: pause)
      guard account.owner == owner else { throw ReaderError.login }
      let latest: Progress?
      do {
        latest = try await account.query("documentImports:latest")
        misses = 0
      } catch {
        misses += 1
        guard misses < 8 else { throw error }
        continue
      }
      guard let latest, latest._id == id else {
        ticket = nil
        throw StoreError(
          errorDescription:
            "Another import started. Find this \(kind.noun) in Library when it’s ready.")
      }
      switch latest.status {
      case "ready":
        guard let article = latest.articleId else { throw ReaderError.service }
        parted = kind == .epub || (latest.units ?? 0) > 0
        stage = .ready(article: article, title: latest.title ?? file.lastPathComponent)
        return
      case "failed":
        ticket = nil
        throw StoreError(errorDescription: explain(latest.failure))
      default: stage = .reading(describe(latest))
      }
    }
    throw StoreError(errorDescription: explain("too_slow"))
  }

  func describe(_ progress: Progress) -> String {
    switch progress.step {
    case "sections": kind == .epub ? "Finding the chapters" : "Finding the sections"
    case "point":
      progress.units.map { "Preparing \(Int($0)) reading parts" } ?? "Preparing it for reading"
    default: kind.start
    }
  }

  func clear(_ account: AccountReader) async {
    guard let ticket, ticket.owner == account.owner else { return }
    try? await account.send("documentImports:dismiss", ["importId": ticket.id])
  }

  nonisolated static func read(_ file: URL, _ kind: Kind) throws -> (Data, String) {
    let scoped = file.startAccessingSecurityScopedResource()
    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
    let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size > 0 else { throw StoreError(errorDescription: "That file is empty.") }
    guard size <= kind.megabytes * 1024 * 1024 else {
      throw StoreError(
        errorDescription:
          "That file is over \(kind.megabytes) MB, which is more than Marginalia can read.")
    }
    let data = try Data(contentsOf: file)
    return (data, SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())
  }
}

struct BookUploadSheet: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  let upload: BookUpload
  let open: (Story) -> Void
  let signIn: () -> Void
  let choose: () -> Void

  var body: some View {
    NavigationStack {
      Group {
        switch upload.stage {
        case .review:
          ScrollView {
            PaperBlank {
              Label(upload.file.lastPathComponent, systemImage: "book.closed")
            } description: {
              Text(
                "Marginalia will upload this file and its name to your account so you can read it on your other devices."
              )
            } actions: {
              if !account.signedIn || account.signedOut {
                Button("Sign in", action: signIn).buttonStyle(DeskButton(primary: true))
              } else {
                Button("Add to account") { upload.start(with: account) }
                  .buttonStyle(DeskButton(primary: true))
              }
              Button("Choose another file", action: choose).buttonStyle(DeskLink())
            }
          }
          .defaultScrollAnchor(.center, for: .alignment)
        case .ready(let article, let title):
          Group {
            if upload.parted {
              BookChapters(articleID: article, title: title, open: open)
            } else {
              UploadedPDF(article: article, title: title, open: open)
            }
          }
          .task { await upload.clear(account) }
        case .failed(let reason):
          PaperBlank {
            Label("This \(upload.kind.noun) wasn’t added", systemImage: "book.closed")
          } description: {
            Text(reason)
          } actions: {
            if !account.signedIn || account.signedOut {
              Button("Sign in", action: signIn).buttonStyle(DeskButton(primary: true))
            } else {
              Button("Try again") { upload.start(with: account) }.buttonStyle(DeskButton())
              Button("Choose another file", action: choose).buttonStyle(DeskLink())
            }
          }
        case .sending: waiting("Sending the \(upload.kind.noun) to your account")
        case .reading(let step): waiting(step)
        }
      }
      .onPaper().navigationTitle("Add a \(upload.kind.noun)").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .escape { dismiss() }
    }
  }

  private func waiting(_ step: String) -> some View {
    VStack(spacing: 16) {
      ProgressView()
      Text(upload.file.deletingPathExtension().lastPathComponent)
        .font(.system(.title2, design: .serif)).multilineTextAlignment(.center).lineLimit(3)
      Text(step).font(.subheadline).foregroundStyle(DeskColor.muted)
      Text("You can close this. The \(upload.kind.noun) appears in Library when it’s ready.")
        .font(.footnote).foregroundStyle(DeskColor.muted).multilineTextAlignment(.center)
    }
    .padding(32).frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
  }
}

private struct UploadedPDF: View {
  @Environment(AccountReader.self) private var account
  let article: String
  let title: String
  let open: (Story) -> Void
  @State private var opening = StoryOpening()

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("Ready to read").font(.footnote).foregroundStyle(DeskColor.muted)
      Text(title).font(.system(.title, design: .serif))
        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      if let failure = opening.failure { Problem(failure) }
      Button(opening.active == nil ? "Start reading" : "Opening…") {
        Feedback.shared.tap()
        opening.failure = nil
        opening.begin(article) { open(try await account.readArticle(article)) }
      }
      .buttonStyle(DeskButton(primary: true)).disabled(opening.active != nil)
    }
    .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .onDisappear { opening.cancel() }
  }
}
