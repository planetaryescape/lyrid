import SwiftUI

struct AccountDeletion: View {
  static let confirmation = "DELETE"
  @Environment(AccountReader.self) private var account
  @State private var typed = ""
  @State private var busy = false
  @State private var problem: String?

  var body: some View {
    PaperForm {
      Section {
        TextField(
          "Type \(Self.confirmation) to confirm", text: $typed,
          prompt: .quiet("Type \(Self.confirmation) to confirm")
        )
        .autocorrectionDisabled().textInputAutocapitalization(.characters)
        Button(busy ? "Deleting…" : "Delete my account", role: .destructive, action: remove)
          .foregroundStyle(DeskColor.loud)
          .disabled(typed != Self.confirmation)
        if let problem { Problem(problem) }
      } footer: {
        Text(
          "This signs you out and starts deleting your library, notes, highlights, keys and connected services. Marginalia also removes your account downloads and ChatGPT connection from this device. Articles you saved only on this device stay here. This can’t be undone."
        ).foregroundStyle(DeskColor.muted)
      }
    }
    .navigationTitle("Delete my account")
    .disabled(busy)
  }

  private func remove() {
    guard let owner = account.owner, !busy else { return }
    busy = true
    problem = nil
    Task {
      defer { busy = false }
      do {
        let deleted: String = try await account.mutate(
          "account:deleteMine", ["confirmation": typed])
        guard deleted == owner else { throw ReaderError.login }
        account.deleted(deleted, requestedBy: owner)
      } catch {
        problem = error.told("Couldn’t delete your account. Try again.")
        return
      }
    }
  }
}

extension AccountReader {
  func deleted(_ id: String, requestedBy: String? = nil) {
    guard !id.isEmpty, id == (requestedBy ?? owner ?? offlineOwner) else { return }
    var pending = Set(preferences.stringArray(forKey: "deletedDownloads") ?? [])
    pending.insert(id)
    preferences.set(Array(pending), forKey: "deletedDownloads")
    measure(false, for: id)
    offline.forget(id)
    if owner == id || owner == nil && offlineOwner == id {
      connected(nil, leaving: true)
      if transport == nil { connect() }
    }
    Task { await removeDeletedDownloads() }
  }

  func removeDeletedDownloads() async {
    guard !removingDownloads, let library else { return }
    removingDownloads = true
    defer { removingDownloads = false }
    var tried = Set<String>()
    while let id = (preferences.stringArray(forKey: "deletedDownloads") ?? []).first(where: {
      !tried.contains($0)
    }) {
      tried.insert(id)
      offline.forget(id)
      var retry = false
      do {
        let copies = try library.removeDownloads(for: id)
        await PictureShelf.shared.forget(copies.removed, keeping: copies.kept)
      } catch { retry = true }
      do {
        if try await !plan.erase(reader: id) {
          library.message =
            "Your account is signed out. ChatGPT couldn’t confirm the change. Disconnect Marginalia in ChatGPT settings too."
        }
      } catch { retry = true }
      if retry {
        library.message =
          "Some data from a deleted account remains here. Marginalia will try again next time you open the app."
      } else {
        let remaining = (preferences.stringArray(forKey: "deletedDownloads") ?? []).filter {
          $0 != id
        }
        preferences.set(remaining.isEmpty ? nil : remaining, forKey: "deletedDownloads")
      }
    }
  }
}
