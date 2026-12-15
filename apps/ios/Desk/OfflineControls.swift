import SwiftUI

extension OfflineLibrary {
  var summary: String {
    guard on else { return "Downloads are off. New articles and books aren’t kept here." }
    guard record.kept > 0 else {
      return record.synced == nil ? "Nothing is downloaded yet." : "You have nothing unread."
    }
    let items = record.total == 1 ? "item" : "items"
    let count =
      record.kept < record.total ? "\(record.kept) of \(record.total)" : "\(record.kept)"
    let verb = record.kept == 1 && record.total <= 1 ? "is" : "are"
    let books =
      record.books == 0 ? "" : ", including \(record.books) \(record.books == 1 ? "book" : "books")"
    return "\(count) unread \(items) \(verb) on this device\(books)."
  }

  var activity: String? {
    guard on else { return nil }
    if constrained {
      return "Waiting because Low Data Mode is on. Downloads start when you turn it off."
    }
    if !online { return "Waiting for a connection." }
    if syncing { return record.total == 0 ? "Checking your library…" : "Downloading your library…" }
    return savingPictures ? "Downloading pictures…" : nil
  }
}

struct OfflineControls: View {
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @State private var clearing = false
  var titled = true

  private var offline: OfflineLibrary { account.offline }
  private var waiting: Int {
    library.stories.filter { $0.accountID != nil && $0.sync?.pending($0) == true }.count
  }

  var body: some View {
    Toggle(
      "Keep unread items on this device",
      isOn: Binding(get: { offline.on }, set: { on in Task { await offline.turn(on) } }))
    VStack(alignment: .leading, spacing: 6) {
      if titled { Text(offline.summary) }
      if let activity = offline.activity { Text(activity) }
      if offline.syncing, offline.record.total > 0 {
        ProgressView(value: Double(offline.record.kept), total: Double(offline.record.total))
          .tint(DeskColor.ink).accessibilityLabel("Downloaded")
      }
      if offline.on, let synced = offline.record.synced {
        Text("Last synced \(synced.formatted(date: .abbreviated, time: .shortened)).")
      }
      if waiting > 0 {
        Text(
          waiting == 1
            ? "1 item has changes waiting to sync." : "\(waiting) items have changes waiting to sync."
        )
      }
      if account.owner == nil { Text("Sign in or reconnect to download more.") }
    }
    .font(.subheadline).foregroundStyle(DeskColor.muted)
    .frame(maxWidth: .infinity, alignment: .leading)
    if let problem = offline.problem { Problem(problem) }
    if offline.on {
      Button(offline.syncing ? "Syncing…" : "Sync now", systemImage: "arrow.triangle.2.circlepath")
      {
        Feedback.shared.tap()
        offline.sync(manual: true)
      }
      .disabled(
        offline.syncing || offline.constrained || !offline.online || account.owner == nil)
    }
    Button("Clear local copy", systemImage: "trash") { clearing = true }
      .disabled(library.activeAccount == nil)
      .question("Clear the local copy?", isPresented: $clearing) {
        Button("Clear local copy", role: .destructive) { Task { await offline.clear() } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "This removes your account’s articles and books from this device. They stay in your account. Articles you keep only on this device stay here, and so does anything with changes your account doesn’t have yet."
            + (offline.on
              ? " Unread items download again the next time you open Marginalia." : "")
        )
      }
    if library.activeAccount == nil {
      Text("Unlock your offline downloads to clear the local copy.")
        .font(.footnote).foregroundStyle(DeskColor.muted)
    }
  }
}

struct OfflineFold: View {
  @Environment(AccountReader.self) private var account
  @State private var open = false

  var body: some View {
    DisclosureGroup(isExpanded: $open) {
      VStack(alignment: .leading, spacing: 14) { OfflineControls(titled: false) }
        .buttonStyle(DeskLink()).padding(.top, 10)
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        Text(account.offline.summary).foregroundStyle(DeskColor.ink)
        if !open, let line = account.offline.problem ?? account.offline.activity {
          Text(line).font(.footnote).foregroundStyle(DeskColor.muted)
        }
      }.font(.subheadline)
    }
  }
}
