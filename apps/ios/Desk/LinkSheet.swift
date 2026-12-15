import SwiftUI

struct LeavingLink: Identifiable {
  let url: URL
  var id: URL { url }
}

@MainActor @Observable final class LinkPeek {
  struct Match: Decodable, Equatable {
    let _id: String
    let title: String
    let estimatedReadMinutes: Double?
    var saved: Bool
  }

  let url: URL
  private(set) var match: Match?
  private(set) var looked = false
  private(set) var busy = false
  private(set) var saved = false
  private(set) var problem: String?

  init(_ url: URL) { self.url = url }

  func look(_ account: AccountReader) async {
    let found: Found<Match>? = try? await account.query(
      "articles:findByUrl", ["url": url.absoluteString])
    match = found?.value
    saved = match?.saved == true
    looked = true
  }

  @discardableResult func save(_ account: AccountReader) async -> String? {
    guard !busy else { return nil }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      if let match {
        try await account.send("savedArticles:save", ["articleId": match._id])
        saved = true
        return match._id
      }
      let story = try await account.saveLink(url)
      saved = true
      return story.sync?.article
    } catch {
      problem = error.plain
      return nil
    }
  }
}

struct LinkSheet: View {
  let open: (URL) -> Void
  @State private var peek: LinkPeek
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL

  init(link: LeavingLink, open: @escaping (URL) -> Void) {
    self.open = open
    _peek = State(initialValue: LinkPeek(link.url))
  }

  private var host: String {
    peek.url.host()?.replacingOccurrences(of: "www.", with: "") ?? peek.url.absoluteString
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(alignment: .firstTextBaseline) {
        Text(peek.match?.title ?? host).font(.system(.title3, design: .serif)).lineLimit(3)
        Spacer()
        Button("Close") { dismiss() }.buttonStyle(DeskLink())
      }
      VStack(alignment: .leading, spacing: 4) {
        Text(
          [
            peek.match == nil ? peek.url.path() : host,
            peek.match?.estimatedReadMinutes.map { "\(Int($0.rounded(.up))) min read" },
          ].compactMap { $0 }.joined(separator: " · ")
        ).font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(2)
      }
      if account.owner != nil {
        HStack(spacing: 10) {
          Button("Read here") { read() }.buttonStyle(DeskButton(primary: true))
          Button(peek.saved ? "Saved" : "Save for later") { Task { await peek.save(account) } }
            .buttonStyle(DeskButton()).disabled(peek.saved)
        }.disabled(peek.busy || !peek.looked)
      } else if !account.away {
        SignInButton(title: "Sign in to read it here").buttonStyle(DeskButton(primary: true))
      } else {
        Text("You’re offline. Saving or reading this link in your account needs a connection.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
      }
      Button("Open the original page") {
        dismiss()
        openURL(peek.url)
      }.buttonStyle(DeskLink())
      if peek.busy {
        ProgressView("Adding this page")
      } else if account.owner != nil, !peek.looked {
        ProgressView("Looking in your library")
      }
      if let problem = peek.problem { Problem(problem) }
    }
    .padding(24).frame(maxWidth: .infinity, alignment: .leading)
    .escape { dismiss() }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
    .presentationBackground(DeskColor.page).presentationDetents([.medium])
    .presentationDragIndicator(.visible)
    .task(id: account.owner) { if account.owner != nil { await peek.look(account) } }
  }

  private func read() {
    Task {
      let id: String?
      if let match = peek.match { id = match._id } else { id = await peek.save(account) }
      guard let id else { return }
      dismiss()
      open(AccountCopy.address(id))
    }
  }
}
