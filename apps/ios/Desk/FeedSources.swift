import SafariServices
import SwiftUI
import UniformTypeIdentifiers

struct FeedSources: View {
  @Environment(AccountReader.self) private var account

  var body: some View {
    Group {
      if let owner = account.owner {
        FeedPanel(account: account, owner: owner).id(owner)
      } else {
        SignedOutBlank("Sign in to manage sources").onPaper()
      }
    }.navigationTitle("Sources")
  }
}

private struct FeedPanel: View {
  @State private var model: FeedSubscriptions
  @State private var input = ""
  @State private var choosing = false
  @State private var importingList = false
  @State private var token = ""
  @State private var disconnecting = false
  @State private var removal: FeedSubscription?
  @State private var managing: FeedSubscription?
  @State private var cursor: String?
  @Environment(\.scenePhase) private var phase

  init(account: AccountReader, owner: String) {
    _model = State(initialValue: FeedSubscriptions(account: account, owner: owner))
  }

  var body: some View {
    PaperList {
      if let issue = model.refreshFailure {
        Section {
          RetryRow(message: issue) { Task { await model.refresh() } }.disabled(model.refreshing)
        }
      }
      if model.refreshFailure == nil {
        Section {
          SourceHealthRow(readwise: model.readwise, refreshing: model.refreshing) {
            Task { await model.refresh() }
          }
        }
      }
      addSection
      if let progress = model.progress { importSection(progress) }
      if let feeds = model.feeds {
        Section("Subscriptions") {
          if feeds.isEmpty {
            Text("No subscriptions yet.").foregroundStyle(DeskColor.muted)
          } else {
            checkSection
            ForEach(feeds) { feed in subscription(feed) }
          }
        }
      } else if model.refreshFailure == nil {
        ProgressView("Loading sources…")
      }
      readwiseSection
      Section {
        Button("Import a reading list…") { importingList = true }
      } footer: {
        Text(
          "Choose a file or connect Instapaper in Safari. Check your account on \(model.account.server.origin) before saving."
        )
      }
      Section {
        NavigationLink("Sending from other apps") { ConnectedApps() }
      }
    }
    .listKeys(
      model.busy || model.refreshFailure != nil
        ? [] : (model.feeds ?? []).map { feed in ListStop(id: feed.id) { managing = feed } },
      at: $cursor
    )
    .question(
      managing?.title ?? "",
      isPresented: Binding(get: { managing != nil }, set: { if !$0 { managing = nil } }),
      presenting: managing
    ) { feed in
      Button(feed.isActive ? "Pause" : "Resume") { toggle(feed) }
      Button("Unsubscribe…") { removal = feed }
      Button("Cancel", role: .cancel) {}
    }
    .sheet(isPresented: $importingList) {
      ReadingListImport(url: model.account.server.readingLists).ignoresSafeArea()
    }
    .sheet(item: $removal) { FeedRemoval(feed: $0, model: model) }
    .fileImporter(
      isPresented: $choosing,
      allowedContentTypes: [.xml, UTType(filenameExtension: "opml") ?? .data]
    ) { result in
      switch result {
      case .success(let url): Task { await model.importFile(url) }
      case .failure: model.failure = "Couldn’t open that file. Choose an OPML or XML file."
      }
    }
    .refreshable { await model.refresh() }
    .task(id: phase) {
      guard phase == .active else { return }
      await model.refresh()
    }
    .task(id: phase == .active && model.watching) {
      while phase == .active && model.watching && !Task.isCancelled {
        do { try await Task.sleep(for: .seconds(3)) } catch { return }
        if model.watching && !model.refreshing && !model.busy {
          await model.refresh()
        }
      }
    }
    .question(
      "Sources",
      isPresented: Binding(get: { model.failure != nil }, set: { if !$0 { model.failure = nil } })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.failure ?? "")
    }
  }

  private var addSection: some View {
    Section {
      TextField("Feed URL", text: $input, prompt: .quiet("Feed URL"))
        .keyboardType(.URL).textContentType(.URL).autocorrectionDisabled()
        .textInputAutocapitalization(.never).submitLabel(.done).onSubmit { add() }
      Button("Add feed", systemImage: "plus") { add() }
        .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      Button("Import OPML", systemImage: "doc.badge.plus") { choosing = true }
      if let message = model.message { Text(message).font(.callout) }
      if model.busy { ProgressView() }
    } header: {
      Text("Feeds")
    } footer: {
      Text("New posts join your library. Marginalia will offer them when you sit down to read.")
        .foregroundStyle(DeskColor.muted)
    }
    .disabled(model.busy)
  }

  private func add() {
    guard let entry = FeedEntry.single(input) else {
      model.failure = "Enter a complete HTTP or HTTPS feed URL without a username or password."
      return
    }
    guard model.feeds?.contains(where: { $0.url == entry.url }) != true else {
      model.failure = "You already subscribe to this feed."
      return
    }
    Feedback.shared.tap()
    Task {
      await model.perform("Couldn’t add this feed. Check the URL and your subscriptions.") {
        let batch = FeedImport(entries: [entry], owner: model.owner)
        try await batch.resume(using: model.account)
        guard let result = batch.outcomes.first else { throw FeedFileError.incomplete }
        switch result.status {
        case .duplicate: return "You already subscribe to this feed."
        case .invalid: return result.message ?? "Check the feed URL."
        case .created: input = ""
        }
        return "Subscribed to \(entry.title)."
      }
    }
  }

  @ViewBuilder private var checkSection: some View {
    if model.starting || model.checking {
      if !model.waitingForRun, let status = model.status, let count = status.total, count > 0 {
        ProgressView(
          "Checked \(status.processed) of \(count)", value: Double(status.processed),
          total: Double(count))
      } else {
        ProgressView("Checking feeds…")
      }
    } else {
      Button("Check now", systemImage: "arrow.clockwise") {
        Feedback.shared.tap()
        Task { await model.check() }
      }
      .disabled(model.busy)
    }
  }

  private func toggle(_ feed: FeedSubscription) {
    Task {
      await model.perform(
        "Couldn’t confirm the change to \(feed.title). Check its state here, then try again."
      ) {
        try await model.account.send("feeds:toggleActive", ["feedId": feed.id])
        return nil
      }
    }
  }

  private func subscription(_ feed: FeedSubscription) -> some View {
    let checking = feed.isActive && (model.checking || model.starting)
    return VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 6) {
          Text(feed.title).font(.headline).listCursor(cursor == feed.id)
          if let host = URL(string: feed.url)?.host() {
            Text(host).foregroundStyle(DeskColor.muted).textSelection(.enabled)
          }
          if !feed.isActive { Label("Paused", systemImage: "pause.fill") }
          if let count = feed.articleCount { Text("\(count) in your library") }
        }
        Spacer()
        Menu {
          Button(feed.isActive ? "Pause" : "Resume", systemImage: feed.isActive ? "pause" : "play")
          {
            toggle(feed)
          }
          Button("Unsubscribe…", systemImage: "minus.circle") { removal = feed }
        } label: {
          Image(systemName: "ellipsis.circle").font(.title3).frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("Manage \(feed.title)")
        .disabled(model.busy || model.refreshFailure != nil)
      }
      if let ms = feed.lastFetchedAt {
        Text("Fetched \(Date(timeIntervalSince1970: ms / 1000), style: .relative) ago")
      }
      if checking && (model.waitingForRun || feed.checkRun != model.status?.run) {
        Text("Waiting to check…")
      } else if checking && feed.checkingSince != nil {
        ProgressView("Checking…")
      } else if let error = feed.trouble {
        Text(error).foregroundStyle(DeskColor.ink)
      }
      if feed.isActive, let hint = model.suggestions.first(where: { $0.feedId == feed.id }) {
        Divider()
        Text(
          "You opened \(hint.opened) of the \(hint.offered) pieces offered from this feed. Still interested?"
        ).font(.callout)
        HStack {
          Button("Keep") {
            Task {
              await model.perform("Couldn’t dismiss this suggestion. Try again.") {
                try await model.account.send("feedSuggestions:keep", ["feedId": feed.id])
                return "We won’t ask about \(feed.title) again for 90 days."
              }
            }
          }
          Button("Unsubscribe…", role: .destructive) { removal = feed }
        }.buttonStyle(DeskButton()).disabled(model.busy)
      }
    }.font(.subheadline).padding(.vertical, 4)
  }

  private func importSection(_ progress: FeedImport) -> some View {
    Section("OPML import") {
      if progress.complete {
        let created = progress.outcomes.filter { $0.status == .created }.count
        let duplicates = progress.outcomes.filter { $0.status == .duplicate }.count
        Text(
          "\(created) added · \(duplicates) already subscribed · \(progress.outcomes.count - created - duplicates) invalid"
        )
      } else {
        ProgressView(
          "\(progress.outcomes.count) of \(progress.entries.count) processed",
          value: Double(progress.outcomes.count), total: Double(progress.entries.count))
        if !model.busy { Button("Resume import") { Task { await model.importFile() } } }
      }
      if !progress.outcomes.isEmpty {
        NavigationLink("Import details") {
          PaperList {
            ForEach(Array(progress.outcomes.enumerated()), id: \.offset) { _, result in
              VStack(alignment: .leading) {
                Text(result.url)
                Text(
                  result.message
                    ?? (result.status == .created
                      ? "Subscribed"
                      : result.status == .duplicate ? "Already subscribed" : "Invalid feed")
                )
                .font(.footnote).foregroundStyle(DeskColor.muted)
              }
            }
          }.navigationTitle("Import details")
        }
      }
    }
  }

  private func connect() {
    let key = token.trimmed
    guard !key.isEmpty else { return }
    Task {
      await model.connectReadwise(key)
      if model.failure == nil { token = "" }
    }
  }

  @ViewBuilder private var readwiseSection: some View {
    if let reader = model.readwise, reader.unavailable != true || reader.source == "saved" {
      readwiseDetails
    }
  }

  private var readwiseDetails: some View {
    Section("Readwise Reader") {
      if let reader = model.readwise {
        if reader.unavailable == true {
          Text("Sync is paused for this account. Your imported articles are still here.")
        } else if reader.connected {
          let syncing = reader.progress?.active == true && reader.error == nil
          if let digits = reader.last4 {
            Text("Connected · Token ending in \(digits)")
          } else {
            Text("Connected")
          }
          if let date = reader.checkedAt ?? reader.syncedAt {
            Text("Last checked \(Date(timeIntervalSince1970: date / 1000), style: .relative) ago")
          }
          if let trouble = reader.trouble { Problem(trouble) }
          if let progress = reader.progress {
            if syncing { ProgressView(progress.phase) }
            Text(
              "\(progress.scanned) checked · \(progress.imported) imported · \(progress.skipped) skipped"
            ).font(.callout)
            if progress.backfilling {
              Text("Older items arrive in batches. You can close the app.").font(.footnote)
            }
          }
          if let pending = reader.pendingAnnotations {
            Text("\(pending) articles awaiting annotation across your library.").font(.footnote)
          }
          if !reader.refused {
            Button(reader.error == nil ? "Sync now" : "Sync again") {
              Task { await model.sync() }
            }.disabled(model.busy || syncing)
          }
        } else {
          Text(
            "Bring in your Inbox, Later and Shortlist. Highlights sync both ways. Finishing a piece archives it in Reader."
          )
        }
      }
      if let reader = model.readwise, reader.unavailable != true,
        reader.source != "saved" || reader.refused
      {
        if reader.source == "deployment" {
          Text("This uses the reader’s shared Readwise token. Connect your own to replace it.")
            .font(.footnote).foregroundStyle(DeskColor.pencil)
        }
        SecureField("Readwise access token", text: $token, prompt: .quiet("Readwise access token"))
          .plainInput().onSubmit(connect)
        Button("Connect Readwise", action: connect).disabled(model.busy || token.trimmed.isEmpty)
      }
      if model.readwise?.source == "saved" {
        Button("Disconnect Readwise", role: .destructive) { disconnecting = true }
          .foregroundStyle(DeskColor.loud)
          .disabled(model.busy)
          .question(
            "Disconnect Readwise?",
            isPresented: $disconnecting
          ) {
            Button("Disconnect", role: .destructive) { Task { await model.disconnectReadwise() } }
            Button("Cancel", role: .cancel) {}
          } message: {
            Text("Articles already imported stay in your library.")
          }
      }
    }
  }
}

private struct ReadingListImport: UIViewControllerRepresentable {
  let url: URL

  func makeUIViewController(context: Context) -> SFSafariViewController {
    SFSafariViewController(url: url)
  }

  func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
