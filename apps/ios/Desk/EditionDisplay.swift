import Foundation
import Observation

struct EditionPane: Decodable, Equatable, Identifiable {
  let id: Int
  let title: String
  let abbreviation: String
  let language: String?
  let reference: String
  let html: String
  let copyright: String
  let publisher: String
  let publisherUrl: String
}

@MainActor @Observable final class EditionDisplay {
  struct Reading: Decodable {
    let panes: [EditionPane]
    let token: String
  }

  private(set) var primary: EditionPane?
  private(set) var other: EditionPane?
  private(set) var verses = [Int: EditionVerse]()
  private(set) var beside = [Int: EditionVerse]()
  private(set) var loading = false
  var problem: String?
  var comparing: Int?
  var studyText = false
  @ObservationIgnored private var token = ""
  static let pulse = Duration.seconds(10)

  func show(_ story: Story, with account: AccountReader) async {
    clear()
    problem = nil
    guard let scripture = story.scripture else { return }
    let selected = studyText ? nil : scripture.mobileEdition
    let ids = [selected, comparing].compactMap { $0 }.filter {
      BibleEdition.mobileEditions[$0] != nil
    }
    guard !ids.isEmpty else { return }
    loading = true
    let wanted = UUID().uuidString.lowercased()
    token = wanted
    do {
      let reading: Reading = try await account.invoke(
        "action", "bibleReading:readComparison",
        ["reference": scripture.reference, "versionIds": ids, "displayToken": wanted])
      guard token == wanted, !Task.isCancelled else { return }
      loading = false
      primary = reading.panes.first { $0.id == selected }
      other = reading.panes.first { $0.id == comparing && $0.id != primary?.id }
      verses = lines(primary, in: story)
      beside = lines(other, in: story)
    } catch {
      guard token == wanted, !Task.isCancelled else { return }
      loading = false
      problem =
        (error as? Refusal)?.reason
        ?? "Couldn’t load this edition. It needs a connection each time you read it."
      return
    }
    await keep(wanted, with: account)
  }

  func clear() {
    token = ""
    loading = false
    primary = nil
    other = nil
    verses = [:]
    beside = [:]
  }

  private func lines(_ pane: EditionPane?, in story: Story) -> [Int: EditionVerse] {
    guard let pane, let reference = story.scripture?.reference else { return [:] }
    return EditionText.matched(
      EditionText.verses(pane.html, reference: reference), to: story.paragraphs)
  }

  private func keep(_ held: String, with account: AccountReader) async {
    while !Task.isCancelled, token == held {
      guard (try? await Task.sleep(for: Self.pulse)) != nil else { return }
      let active: String? = try? await account.query("bible:activeLicensedReading")
      guard !Task.isCancelled, token == held else { return }
      if active != held {
        clear()
        problem =
          "This edition stopped showing here because it opened somewhere else or the connection dropped."
        return
      }
    }
  }
}
