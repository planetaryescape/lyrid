import CryptoKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable final class BookUpload: Identifiable {
  enum Stage: Equatable {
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

  nonisolated static let limit = 32 * 1024 * 1024
  let file: URL
  private(set) var stage = Stage.sending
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
    self.pause = pause
    self.post = post
  }

  static func isBook(_ url: URL) -> Bool { url.pathExtension.lowercased() == "epub" }

  static func explain(_ failure: String?) -> String {
    switch failure {
    case "protected": "This book is protected, so Marginalia can’t read it. Choose a copy without DRM."
    case "not_epub": "This file isn’t a valid EPUB."
    case "too_long": "This book is larger or more complex than Marginalia can read."
    case "too_slow": "This book took too long to read. Try again."
    case "empty": "Marginalia found no text in this book."
    default: "Marginalia couldn’t open this book. The file may be damaged."
    }
  }

  func start(with account: AccountReader) {
    guard task == nil else { return }
    stage = .sending
    task = Task {
      do { try await run(account) } catch {
        stage = .failed(error.localizedDescription)
      }
      task = nil
    }
  }

  func run(_ account: AccountReader) async throws {
    guard let owner = account.owner else {
      throw StoreError(
        errorDescription: "Sign in first. Your account prepares the chapters of a book.")
    }
    if let ticket, ticket.owner == owner {
      stage = .reading("Reading the chapters")
      try await follow(ticket.id, owner, account)
      return
    }
    let file = file
    let (data, digest) = try await Task.detached { try Self.read(file) }.value
    guard account.owner == owner else { throw ReaderError.login }
    let address: String = try await account.mutate(
      "documentImports:generateUploadUrl",
      ["sha256": digest, "size": data.count, "format": "epub"])
    guard let url = URL(string: address), url.scheme == "https" else { throw ReaderError.service }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/epub+zip", forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 300
    let (body, response) = try await post(request, data)
    guard let code = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else {
      throw StoreError(errorDescription: "The upload didn’t finish. Try again.")
    }
    let stored = try JSONDecoder().decode(Stored.self, from: body)
    guard account.owner == owner else { throw ReaderError.login }
    let receipt: Receipt = try await account.mutate(
      "documentImports:start",
      ["storageId": stored.storageId, "fileName": file.lastPathComponent, "format": "epub"])
    guard receipt.ok, let id = receipt.importId else {
      throw StoreError(errorDescription: receipt.error ?? "The upload didn’t finish. Try again.")
    }
    ticket = (owner, id)
    stage = .reading("Reading the chapters")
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
          errorDescription: "Another import started. Find this book in Library when it’s ready.")
      }
      switch latest.status {
      case "ready":
        guard let article = latest.articleId else { throw ReaderError.service }
        stage = .ready(article: article, title: latest.title ?? file.lastPathComponent)
        return
      case "failed":
        ticket = nil
        throw StoreError(errorDescription: Self.explain(latest.failure))
      default: stage = .reading(Self.describe(latest))
      }
    }
    throw StoreError(errorDescription: Self.explain("too_slow"))
  }

  static func describe(_ progress: Progress) -> String {
    switch progress.step {
    case "sections": "Finding the chapters"
    case "point":
      progress.units.map { "Preparing \(Int($0)) reading parts" } ?? "Preparing it for reading"
    default: "Reading the chapters"
    }
  }

  func clear(_ account: AccountReader) async {
    guard let ticket, ticket.owner == account.owner else { return }
    try? await account.send("documentImports:dismiss", ["importId": ticket.id])
  }

  nonisolated static func read(_ file: URL) throws -> (Data, String) {
    let scoped = file.startAccessingSecurityScopedResource()
    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
    let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size > 0 else { throw StoreError(errorDescription: "That file is empty.") }
    guard size <= limit else {
      throw StoreError(
        errorDescription: "That file is over 32 MB, which is more than Marginalia can read.")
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

  var body: some View {
    NavigationStack {
      Group {
        switch upload.stage {
        case .ready(let article, let title):
          BookChapters(articleID: article, title: title, open: open)
            .task { await upload.clear(account) }
        case .failed(let reason):
          ContentUnavailableView {
            Label("This book wasn’t added", systemImage: "book.closed")
          } description: {
            Text(reason)
          } actions: {
            if account.owner == nil {
              Button("Sign in", action: signIn).buttonStyle(DeskButton(primary: true))
            } else {
              Button("Try again") { upload.start(with: account) }.buttonStyle(DeskButton(primary: true))
            }
          }
        case .sending: waiting("Sending the book to your account")
        case .reading(let step): waiting(step)
        }
      }
      .onPaper().navigationTitle("Add a book").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
    }
    .task { upload.start(with: account) }
  }

  private func waiting(_ step: String) -> some View {
    VStack(spacing: 16) {
      ProgressView()
      Text(upload.file.deletingPathExtension().lastPathComponent)
        .font(.system(.title2, design: .serif)).multilineTextAlignment(.center).lineLimit(3)
      Text(step).font(.subheadline).foregroundStyle(DeskColor.muted)
      Text("You can close this. The book appears in Library when it’s ready.")
        .font(.footnote).foregroundStyle(DeskColor.muted).multilineTextAlignment(.center)
    }
    .padding(32).frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
  }
}
