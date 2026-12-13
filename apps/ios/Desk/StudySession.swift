import Foundation
import Observation

@MainActor @Observable final class StudySession {
  let id: String
  private(set) var study: StudyRecord?
  private(set) var findings: [StudyFinding]?
  private(set) var extraSources = [StudySourceName]()
  private(set) var failed = false
  private(set) var resultFailed = false
  private(set) var lost = false
  private(set) var busy = false
  private(set) var problem: String?
  private(set) var refused = false
  private(set) var removed = false
  nonisolated static let pulse = Duration.seconds(3)
  @ObservationIgnored private var shownRun: String?

  init(_ id: String) { self.id = id }

  var running: Bool { study?.running == true }
  var published: StudyRun? { study?.publishedRun }

  func outdated(_ source: String?) -> Bool {
    guard let source, let study else { return false }
    return source != study.sourceHash
  }

  func load(_ account: AccountReader) async {
    failed = false
    do {
      try await fetch(account)
      lost = false
    } catch {
      guard !Task.isCancelled else { return }
      if study == nil { failed = true } else { lost = true }
    }
  }

  func watch(_ account: AccountReader, every pulse: Duration = StudySession.pulse) async {
    while running, !removed {
      guard (try? await Task.sleep(for: pulse)) != nil else { return }
      await load(account)
    }
  }

  func loadResult(_ account: AccountReader) async {
    guard let run = published?.runId else { return }
    resultFailed = false
    do {
      let page: PagedEntries<StudyFinding> = try await account.query(
        "scriptureStudy:findings", ["runId": run, "paginationOpts": Self.firstPage])
      guard published?.runId == run else { return }
      findings = page.page
      await loadExtraSources(account)
    } catch { if !Task.isCancelled, published?.runId == run { resultFailed = true } }
  }

  func loadExtraSources(_ account: AccountReader) async {
    guard let run = published?.runId else { return }
    let rows: [StudyExtraSource]? = try? await account.query(
      "scriptureStudyFollowUps:sources", ["runId": run])
    guard let rows, published?.runId == run else { return }
    extraSources = rows.map(\.name)
  }

  func refresh(_ account: AccountReader) async {
    guard !running else { return }
    var args: [String: Any] = ["studyId": id, "requestKey": UUID().uuidString.lowercased()]
    args["publishedRunId"] = published?.runId
    refused = false
    let done = await run(
      "The study could not start again. If you changed your AI models, start a new study of these verses. Otherwise wait for any other study to finish, then try again."
    ) {
      try await account.send("scriptureStudy:refresh", args)
    }
    refused = !done
    if done { await load(account) }
  }

  func stop(_ account: AccountReader) async {
    guard let active = study?.activeRun, active.running else { return }
    let done = await run("The study may still be running. Choose Stop study again.") {
      try await account.send("scriptureStudy:cancel", ["studyId": id, "runId": active.runId])
    }
    if done { await load(account) }
  }

  func remove(_ account: AccountReader) async {
    removed = await run("This study could not be deleted. Try again.") {
      try await account.send("scriptureStudy:remove", ["studyId": id])
    }
  }

  func sources() -> [StudySourceName] {
    var names = [StudySourceName]()
    for source in (published?.sources ?? []) + extraSources
    where !names.contains(where: { $0.evidenceId == source.evidenceId }) {
      names.append(source)
    }
    let teaching = published?.teaching.map {
      [$0.centralReading, $0.context, $0.application.principle, $0.application.boundary]
        .flatMap(\.evidenceIds)
    }
    let found = (findings ?? []).flatMap { finding in
      finding.evidenceIds + finding.interpretations.flatMap(\.evidenceIds)
        + finding.relatedPassages.map(\.evidenceId)
    }
    for id in (teaching ?? []) + found where !names.contains(where: { $0.evidenceId == id }) {
      names.append(StudySourceName(evidenceId: id, title: "Saved source", referenceKey: ""))
    }
    return names
  }

  private static var firstPage: [String: Any] { ["cursor": NSNull(), "numItems": 6] }

  private func fetch(_ account: AccountReader) async throws {
    let record: StudyRecord = try await account.query("scriptureStudy:get", ["studyId": id])
    guard !removed else { return }
    if record.publishedRun?.runId != shownRun {
      shownRun = record.publishedRun?.runId
      findings = nil
      extraSources = []
      resultFailed = false
    }
    study = record
  }

  private func run(_ failure: String, _ work: () async throws -> Void) async -> Bool {
    guard !busy else { return false }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await work()
      return true
    } catch {
      problem = (error as? Refusal)?.reason ?? failure
      return false
    }
  }
}
