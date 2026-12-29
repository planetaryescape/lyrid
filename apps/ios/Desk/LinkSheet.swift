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
  @State private var height = 280.0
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

  private var details: String {
    [
      peek.match == nil ? peek.url.path() : host,
      peek.match?.estimatedReadMinutes.map { "\(Int($0.rounded(.up))) min read" },
    ].compactMap { $0 }.filter { !$0.isEmpty && $0 != "/" }.joined(separator: " · ")
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        header
        actions
        if peek.busy {
          ProgressView("Adding this page")
        } else if account.owner != nil, !peek.looked {
          ProgressView("Looking in your library")
        }
        if let problem = peek.problem { Problem(problem) }
        VStack(alignment: .leading, spacing: 4) {
          Rectangle().fill(DeskColor.rule).frame(height: 1)
          Button("Open the original page", systemImage: "arrow.up.right") {
            dismiss()
            openURL(peek.url)
          }.buttonStyle(DeskLink())
        }.padding(.trailing, 12)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: 520, alignment: .leading).frame(maxWidth: .infinity)
      .padding(.leading, 24).padding(.trailing, 12).padding(.top, 16)
      .onGeometryChange(for: Double.self) { $0.size.height } action: { height = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .escape { dismiss() }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
    .presentationBackground(DeskColor.page)
    .presentationDetents([.height(height)])
    .presentationSizing(.form.fitted(horizontal: false, vertical: true))
    .presentationDragIndicator(.visible)
    .task(id: account.owner) { if account.owner != nil { await peek.look(account) } }
  }

  private var header: some View {
    HStack(alignment: .top, spacing: 8) {
      VStack(alignment: .leading, spacing: 6) {
        Text(peek.match?.title ?? host).font(.system(.title3, design: .serif))
          .lineLimit(3).accessibilityAddTraits(.isHeader)
        if !details.isEmpty {
          Text(details).font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(2)
        }
      }
      .padding(.top, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      Button("Close", systemImage: "xmark") { dismiss() }.buttonStyle(RoomyIcon())
        .foregroundStyle(DeskColor.soft)
    }
  }

  @ViewBuilder private var actions: some View {
    if account.owner != nil {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) { readButton; saveButton }.padding(.trailing, 12)
        VStack(alignment: .leading, spacing: 10) { readButton; saveButton }.padding(.trailing, 12)
      }.disabled(peek.busy || !peek.looked)
    } else if !account.away {
      SignInButton(title: "Sign in to read it here").buttonStyle(DeskButton(primary: true))
    } else {
      Text("You’re offline. Saving or reading this link in your account needs a connection.")
        .font(.footnote).foregroundStyle(DeskColor.muted)
    }
  }

  private var readButton: some View {
    Button("Read here") { read() }.buttonStyle(DeskButton(primary: true))
  }

  private var saveButton: some View {
    Button(
      peek.saved ? "Saved" : "Save for later",
      systemImage: peek.saved ? "checkmark" : "bookmark"
    ) { Task { await peek.save(account) } }
      .buttonStyle(DeskButton()).disabled(peek.saved)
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
