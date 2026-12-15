import Foundation

@MainActor @Observable final class ArticleDraft {
  var pasting = false
  var link = ""
  var title = ""
  var text = ""
  var deviceOnly = false {
    didSet { if deviceOnly { clearSignInRequest() } }
  }
  private(set) var saving = false
  private(set) var saved = false
  @ObservationIgnored private var turn = UUID()
  private(set) var problem: String?
  private var content: String { (pasting ? text : link).trimmed }
  var complete: Bool { !saving && !content.isEmpty }
  var started: Bool { !title.trimmed.isEmpty || !text.trimmed.isEmpty }
  private let replaced: URL?
  static let signIn = "Sign in to save this to your account, or choose This device only."

  func needsSignIn(_ account: AccountReader) -> Bool {
    !deviceOnly && account.offlineOwner != nil && account.signedOut
  }

  func clearSignInRequest() {
    if problem == Self.signIn { problem = nil }
  }

  init(replacing url: URL? = nil) {
    replaced = url
    pasting = url != nil
  }

  func save(
    to account: AccountReader, _ library: Library, within limit: Duration = .seconds(15)
  ) async -> Bool {
    guard !saving else { return false }
    problem = nil
    saved = false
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
        ? Self.signIn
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
    guard let recipient = account.owner ?? account.offlineOwner else { throw ReaderError.login }
    saving = true
    defer { if turn == now { saving = false } }
    try await account.ready(within: limit)
    guard turn == now else { return }
    try Task.checkCancellation()
    guard account.owner == recipient else {
      throw Refusal(reason: "Your account changed. Check where you want to save this article.")
    }
    let article = try await keep()
    guard turn == now else { return }
    guard account.owner == recipient else { throw ReaderError.login }
    saved = true
    Task {
      if account.owner == recipient { await account.collect(article) }
    }
  }
}
