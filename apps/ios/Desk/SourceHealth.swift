import SwiftUI

struct SourceHealth: Decodable, Equatable {
  struct Report: Equatable {
    let line: String
    var failed = false
  }

  let ready: Bool
  let total: Double?
  let failed: Double?
  let failingTitle: String?

  static func report(_ feeds: SourceHealth?, _ readwise: FeedReadwise?, now: Date = .now) -> Report
  {
    if readwise?.error != nil { return Report(line: "Readwise sync failed.", failed: true) }
    guard let feeds, feeds.ready, let total = feeds.total, let readwise else {
      return Report(line: "Checking source status…")
    }
    let failed = Int(feeds.failed ?? 0)
    if failed == 1 {
      return Report(
        line: "“\(feeds.failingTitle ?? "A source")” couldn’t be fetched.", failed: true)
    }
    if failed > 1 { return Report(line: "\(failed) sources couldn’t be fetched.", failed: true) }
    let sync =
      !readwise.connected
      ? "Readwise not connected"
      : readwise.syncedAt.map { "Readwise synced " + ago($0, now) } ?? "Readwise first sync pending"
    let count = total == 0 ? "No sources yet" : "\(Int(total)) \(total == 1 ? "source" : "sources")"
    return Report(line: "\(sync) · \(count)")
  }

  static func ago(_ time: Double, _ now: Date) -> String {
    let date = Date(timeIntervalSince1970: time / 1000)
    guard now.timeIntervalSince(date) >= 60 else { return "just now" }
    let style = RelativeDateTimeFormatter()
    style.unitsStyle = .full
    return style.localizedString(for: date, relativeTo: now)
  }
}

struct SourceHealthRow: View {
  @Environment(AccountReader.self) private var account
  let readwise: FeedReadwise?
  let refreshing: Bool
  let again: () -> Void
  @State private var feeds: SourceHealth?
  @State private var unknown = false

  var body: some View {
    VStack(alignment: .leading) {
      if unknown {
        Text("Couldn’t check whether your sources work.")
          .font(.subheadline).foregroundStyle(DeskColor.pencil)
        Button("Check again", action: again).buttonStyle(DeskLink())
      } else {
        let report = SourceHealth.report(feeds, readwise)
        if report.failed {
          Problem(report.line)
        } else {
          Text(report.line).font(.subheadline).foregroundStyle(DeskColor.pencil)
        }
      }
    }
    .task(id: refreshing) {
      guard !refreshing, let owner = account.owner else { return }
      let next: SourceHealth? = try? await account.query("feedStatus:status")
      guard account.owner == owner, !Task.isCancelled else { return }
      if let next { feeds = next }
      unknown = feeds == nil
    }
  }
}

struct CatchUp: Decodable, Equatable {
  let articlesQueued: Double
  let itemsQueued: Double

  var line: String {
    let done = [
      itemsQueued > 0
        ? "\(Int(itemsQueued)) \(itemsQueued == 1 ? "item" : "items") indexed for search" : nil,
      articlesQueued > 0
        ? "\(Int(articlesQueued)) \(articlesQueued == 1 ? "article" : "articles") sent for margin notes"
        : nil,
    ].compactMap { $0 }
    return "Catching up on what was saved without a key"
      + (done.isEmpty ? "…" : ": \(done.joined(separator: " and ")) so far.")
  }
}

@MainActor @Observable final class CatchUpWatch {
  private(set) var progress: CatchUp?

  func follow(_ account: AccountReader) async {
    while !Task.isCancelled, let owner = account.owner {
      do {
        let next: CatchUp? = try await account.query("catchUp:status")
        guard account.owner == owner else { return }
        progress = next
      } catch {}
      try? await Task.sleep(for: .seconds(progress == nil ? 20 : 5))
    }
  }
}
