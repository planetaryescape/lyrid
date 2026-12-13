import SwiftUI

@MainActor @Observable final class DeskSources {
  private(set) var enabled = false
  private(set) var scope = DeskScope.articles
  private(set) var saving = false
  private(set) var refused: DeskScope?
  @ObservationIgnored private var owner: String?

  func load(_ account: AccountReader) async {
    if owner != account.owner {
      owner = account.owner
      enabled = false
      scope = .articles
      refused = nil
    }
    guard let owner else { return }
    let stored: ReadingPreferences? = try? await account.query("bible:preferences")
    guard let stored, !saving, !Task.isCancelled, account.owner == owner else { return }
    enabled = stored.enabled
    scope = stored.enabled ? DeskScope(rawValue: stored.scope) ?? .articles : .articles
  }

  func choose(_ next: DeskScope, _ account: AccountReader) async {
    guard !saving, next != scope, let owner = account.owner else { return }
    let before = scope
    saving = true
    refused = nil
    scope = next
    defer { saving = false }
    do {
      try await account.send("bible:setPreferences", ["scope": next.rawValue])
      guard account.owner == owner else { return }
      account.preferenceRevision += 1
    } catch {
      guard account.owner == owner else { return }
      scope = before
      refused = next
    }
  }
}

struct DeskSourceMenu: View {
  @Environment(AccountReader.self) private var account
  let sources: DeskSources

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Menu {
        Picker("Look in", selection: choice) {
          ForEach(DeskScope.allCases) { Text($0.label).tag($0) }
        }
      } label: {
        HStack(spacing: 6) {
          Text("Look in").foregroundStyle(DeskColor.muted)
          Text(sources.scope.label).foregroundStyle(DeskColor.soft)
          Image(systemName: "chevron.up.chevron.down").font(.caption2)
            .foregroundStyle(DeskColor.muted)
        }
        .font(.subheadline).frame(minHeight: 44).contentShape(Rectangle())
      }
      .disabled(sources.saving)
      .accessibilityLabel("Look in")
      .accessibilityValue(sources.scope.label)
      if let refused = sources.refused {
        Problem("Your account didn’t save this choice.")
        Button("Try again") { Task { await sources.choose(refused, account) } }
          .buttonStyle(DeskLink())
      }
    }
  }

  private var choice: Binding<DeskScope> {
    Binding(
      get: { sources.scope },
      set: { next in Task { await sources.choose(next, account) } })
  }
}
