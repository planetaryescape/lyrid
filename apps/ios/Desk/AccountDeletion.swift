import SwiftUI

struct AccountDeletion: View {
  static let confirmation = "DELETE"
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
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
          .disabled(typed != Self.confirmation)
        if let problem { Problem(problem) }
      } footer: {
        Text(
          "This removes your library, notes, highlights, saved keys, app tokens and Readwise connection, then your sign-in. It also removes your account articles from this device. This can’t be undone."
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
        try await account.send("account:deleteMine", ["confirmation": typed])
      } catch {
        problem = (error as? Refusal)?.reason ?? "Couldn’t delete your account. Try again."
        return
      }
      account.offline.forget()
      library.stories.removeAll { $0.accountID == owner }
      library.save()
      do { try await account.signOut() } catch {
        account.connected(nil, leaving: true)
        account.connect()
      }
    }
  }
}
