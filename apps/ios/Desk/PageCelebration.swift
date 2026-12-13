import SwiftUI

@MainActor @Observable final class PageCelebration {
  struct Mark: Equatable {
    let day: String
    let words: Int
    let goal: Int?
    let visible: Bool

    func crossed(from old: Mark?) -> Bool {
      guard let old, let goal, old.day == day, old.visible, visible, old.goal == goal else {
        return false
      }
      return old.words < goal && words >= goal
    }
  }

  private(set) var failed = false
  var message: String?
  @ObservationIgnored private var owner: String?
  @ObservationIgnored private var last: Mark?

  func check(_ account: AccountReader) async {
    if owner != account.owner {
      owner = account.owner
      (last, message, failed) = (nil, nil, false)
    }
    guard let owner, var pages = await read(account) else { return }
    if !pages.history.contains(where: { $0.day == pages.today }) {
      do {
        try await account.send("readingPages:initializeDay", ["timeZone": pages.timeZone])
        pages = await read(account) ?? pages
        failed = false
      } catch { if account.owner == owner, !Task.isCancelled { failed = true } }
    } else {
      failed = false
    }
    guard account.owner == owner, !Task.isCancelled else { return }
    let row = pages.history.first { $0.day == pages.today }
    let mark = Mark(
      day: pages.today, words: row?.creditedWords ?? 0, goal: row?.goalWords,
      visible: pages.visible)
    let reached = mark.crossed(from: last)
    last = mark
    guard reached else { return }
    let claimed: Bool? = try? await account.mutate(
      "readingPages:claimCelebration", ["day": mark.day])
    guard claimed == true, account.owner == owner else { return }
    message = "Daily goal reached. \(RoomPages.format(mark.words)) estimated pages today."
  }

  func follow(_ account: AccountReader, every pause: Duration) async {
    while !Task.isCancelled, account.owner != nil {
      await check(account)
      try? await Task.sleep(for: pause)
    }
  }

  private func read(_ account: AccountReader) async -> RoomPages? {
    let date = RoomDate()
    let pages: RoomPages? = try? await account.query(
      "readingPages:overview", ["timeZone": date.zone, "today": date.today, "days": 1])
    return account.owner == owner && !Task.isCancelled ? pages : nil
  }
}

private struct CelebrationNotice: ViewModifier {
  let celebration: PageCelebration
  let visible: Bool
  @Environment(\.accessibilityReduceMotion) private var still

  func body(content: Content) -> some View {
    content.overlay(alignment: .top) {
      if visible, let message = celebration.message {
        Button {
          celebration.message = nil
        } label: {
          Label(message, systemImage: "checkmark").font(.subheadline)
            .foregroundStyle(DeskColor.ink).multilineTextAlignment(.leading)
            .padding(.horizontal, 18).padding(.vertical, 14)
            .background(DeskColor.surface, in: .rect(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
        }
        .buttonStyle(.plain).accessibilityHint("Closes this message")
        .padding(.horizontal, 24).padding(.top, 8)
        .transition(still ? .opacity : .move(edge: .top).combined(with: .opacity))
        .task(id: message) {
          Feedback.shared.tap()
          AccessibilityNotification.Announcement(message).post()
          try? await Task.sleep(for: .seconds(6))
          if !Task.isCancelled, celebration.message == message { celebration.message = nil }
        }
      }
    }
    .animation(.easeOut(duration: 0.2), value: celebration.message)
  }
}

extension View {
  func celebrates(_ celebration: PageCelebration, when visible: Bool = true) -> some View {
    modifier(CelebrationNotice(celebration: celebration, visible: visible))
  }
}
