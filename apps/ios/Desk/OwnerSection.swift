import SwiftUI

@MainActor @Observable final class OwnerDuties {
  private struct Setup: Decodable { let step: String }

  private(set) var waiting = 0
  private(set) var unfinished = false

  var badge: String { waiting > 0 ? "\(waiting) waiting" : "" }

  func load(_ account: AccountReader) async {
    guard let owner = account.owner else { return }
    async let count: Double? = try? account.query("waitlist:pendingCount")
    async let setup: Setup? = try? account.query("ownerSetup:status")
    let (waiting, step) = await (count, setup?.step)
    guard account.owner == owner, !Task.isCancelled else { return }
    if let waiting { self.waiting = Int(waiting) }
    if let step { unfinished = step != "complete" && step != "not-owner" }
  }
}

struct OwnerSection: View {
  @Environment(AccountReader.self) private var account
  @State private var duties = OwnerDuties()

  var body: some View {
    Section {
      NavigationLink {
        ReaderAccessView()
      } label: {
        LabeledContent("Readers", value: duties.badge)
      }
      .onAppear { Task { await duties.load(account) } }
      if duties.unfinished { NavigationLink("Finish owner setup") { OwnerSetup() } }
    } header: {
      Text("This reader")
    } footer: {
      Text(
        duties.unfinished
          ? "Owner setup reviews your sign-in options and first library choices. Your account and reading stay as they are."
          : "Approve people who ask to join, and turn access on or off."
      ).foregroundStyle(DeskColor.muted)
    }
  }
}
