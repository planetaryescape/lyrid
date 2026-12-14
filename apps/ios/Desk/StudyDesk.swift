import Foundation
import Observation

@MainActor @Observable final class StudyDesk {
  private(set) var past = [StudyPast]()
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var starting = false
  private(set) var problem: String?
  private(set) var source: String?
  static let history = 20

  func load(_ story: Story, _ account: AccountReader) async {
    guard account.holds(story), let article = story.sync?.article else { return }
    failure = nil
    do {
      past = try await account.query("scriptureStudy:listByArticle", ["articleId": article])
      loaded = true
    } catch {
      if !Task.isCancelled { failure = error.blocking("Couldn’t load your saved studies.") }
    }
  }

  func findSource(_ story: Story, _ account: AccountReader) async {
    guard account.holds(story), let article = story.sync?.article else { return }
    if let hash = try? await account.studySource(article).hash { source = hash }
  }

  func start(_ selection: StudySelection, _ story: Story, _ account: AccountReader) async -> String?
  {
    guard !starting, account.holds(story), let article = story.sync?.article else { return nil }
    struct Admission: Decodable { let studyId: String }
    starting = true
    problem = nil
    defer { starting = false }
    do {
      guard let hash = try await account.studySource(article).hash else { throw ReaderError.empty }
      source = hash
      let admitted: Admission = try await account.mutate(
        "scriptureStudy:start",
        [
          "articleId": article, "selection": selection.arguments, "sourceHash": hash,
          "requestKey": UUID().uuidString.lowercased(),
        ])
      return admitted.studyId
    } catch {
      guard !Task.isCancelled else { return nil }
      problem = (error as? Refusal)?.reason ?? Self.refused
      return nil
    }
  }

  func refuse(_ reason: String?) { problem = reason }

  func forget(_ study: String) { past.removeAll { $0.id == study } }

  static let refused =
    "The study could not start. You can run one study at a time and six in an hour. Check in Settings that Bible reading is on and an AI provider is connected, then try again."
}
