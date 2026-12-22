import SwiftUI

@MainActor @Observable final class OwnerDuties {
  private struct Setup: Decodable { let step: String }

  private(set) var unfinished = false

  func load(_ account: AccountReader) async {
    guard let owner = account.owner else { return }
    let setup: Setup? = try? await account.query("ownerSetup:status")
    guard account.owner == owner, !Task.isCancelled else { return }
    if let step = setup?.step { unfinished = step != "complete" && step != "not-owner" }
  }
}

struct OwnerSection: View {
  @Environment(AccountReader.self) private var account
  @State private var duties = OwnerDuties()

  var body: some View {
    Section {
      NavigationLink("Readers") { ReaderAccessView() }
      .onAppear { Task { await duties.load(account) } }
      if duties.unfinished { NavigationLink("Finish owner setup") { OwnerSetup() } }
    } header: {
      Text("This reader")
    } footer: {
      Text(
        duties.unfinished
          ? "Owner setup reviews your sign-in options and first library choices. Your account and reading stay as they are."
          : "See who has an account, and turn access on or off."
      ).foregroundStyle(DeskColor.muted)
    }
  }
}
