import Foundation

@MainActor @Observable final class ArticleDraft {
  var pasting = false
  var link = ""
  var title = ""
  var text = ""
  var deviceOnly = false
  private(set) var saving = false
  private(set) var saved = false
  @ObservationIgnored private var turn = UUID()
  private(set) var problem: String?
  private var content: String { (pasting ? text : link).trimmed }
  var complete: Bool { !saving && !content.isEmpty }
  var started: Bool { !title.trimmed.isEmpty || !text.trimmed.isEmpty }
  private let replaced: URL?

  init(replacing url: URL? = nil) {
    replaced = url
    pasting = url != nil
  }

  func save(
    to account: AccountReader, _ library: Library, within limit: Duration = .seconds(15)
  ) async -> Bool {
    guard !saving else { return false }
    problem = nil
    let now = UUID()
    turn = now
    do {
      if pasting {
        let lines = Story.split(content)
        guard let first = lines.first else { throw ReaderError.empty }
        let name = title.trimmed.isEmpty ? String(first.prefix(65)) : title.trimmed
        if deviceOnly || !account.signedIn {
          try library.add(Story(title: name, url: replaced, paragraphs: lines))
        } else {
          try await send(to: account, library, within: limit) {
            try await account.keepText(name, lines)
          }
        }
        if turn == now, let replaced { try library.dismiss(replaced) }
      } else {
        guard let url = URL(string: content), url.isArticle else { throw ReaderError.invalid }
        if deviceOnly || !account.signedIn {
          try Inbox.save(url)
          Task { await library.receive() }
        } else {
          try await send(to: account, library, within: limit) { try await account.keepLink(url) }
        }
      }
      return turn == now
    } catch _ where turn != now {
      return false
    } catch is CancellationError {
      return false
    } catch ReaderError.login {
      problem =
        account.signedIn
        ? "You’re signed out. Sign in to save this to your account, or choose This device only."
        : "You’re signed out. Choose Save again to keep this on your device."
    } catch ReaderError.service, ReaderError.unreachable {
      problem =
        "Your account didn’t save this. Check your connection and try again, or choose This device only."
    } catch { problem = error.plain }
    return false
  }

  func stop() {
    turn = UUID()
    saving = false
    problem =
      "Marginalia stopped waiting. The article may still reach your account. If you save it again without changes, you won’t get a second copy."
  }

  private func send(
    to account: AccountReader, _ library: Library, within limit: Duration,
    _ keep: () async throws -> String
  ) async throws {
    let now = turn
    saving = true
    defer { if turn == now { saving = false } }
    try await account.ready(within: limit)
    let article = try await keep()
    saved = true
    Task { await account.collect(article) }
  }
}
