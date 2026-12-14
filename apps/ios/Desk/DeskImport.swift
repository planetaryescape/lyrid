import Observation
import SwiftUI

struct ImportedDocument: Decodable, Equatable {
  struct Diagnostic: Decodable, Equatable { let code: String }

  let _id: String
  let fileName: String
  var format: String?
  let status: String
  let step: String
  var pages: Double?
  var units: Double?
  var articleId: String?
  var title: String?
  var author: String?
  var firstUnitTitle: String?
  var firstUnitMinutes: Double?
  var minutes: Double?
  var failure: String?
  var diagnostic: Diagnostic?

  var epub: Bool { format == "epub" }
  var kind: String { epub ? "EPUB" : "PDF" }
  var reading: Bool { status == "reading" }
  var name: String {
    if let title, !title.trimmed.isEmpty { return title }
    return epub ? "Your EPUB" : (fileName as NSString).deletingPathExtension
  }

  var share: Double {
    switch step {
    case "point": 0.92
    case "sections": 0.68
    default: 0.4
    }
  }

  var done: [String] {
    guard step != "text" else { return [] }
    let text =
      epub
      ? "Text from its chapters"
      : pages.map { "Text from all \(Int($0).formatted()) pages" } ?? "Text from every page"
    guard step == "point" else { return [text] }
    return [
      text,
      units.map { "\(Int($0).formatted()) reading parts from its chapters" }
        ?? "Headings and paragraphs",
    ]
  }

  var current: String {
    switch step {
    case "point": "Opening it for reading…"
    case "sections": "Finding its sections…"
    default: "Reading the text…"
    }
  }

  var facts: String {
    var facts = [String]()
    if !epub, let pages { facts.append("\(Int(pages).formatted()) pages") }
    if let units {
      let each = minutes.flatMap { units > 0 ? max(1, Int(($0 / units).rounded())) : nil }
      facts.append(
        "\(Int(units).formatted()) \(epub ? "reading sections" : "parts")"
          + (each.map { " of about \($0) min" } ?? ""))
    } else if let minutes, minutes > 0 {
      facts.append("\(Int(minutes)) min")
    }
    return facts.joined(separator: " · ")
  }

  var opening: String {
    guard units != nil, let firstUnitTitle, let firstUnitMinutes else {
      return "Marginalia reads alongside you as you go."
    }
    return "Starts with “\(firstUnitTitle)”, \(Int(firstUnitMinutes)) min."
  }

  var problem: (heading: String, copy: ImportCopy) {
    guard diagnostic?.code == "unexpected_failure" else {
      return ("Couldn’t read this \(kind)", .failure(failure, epub: epub))
    }
    return (
      "Couldn’t complete this import",
      ImportCopy(sentence: "Something went wrong while Marginalia read this file. Try again.")
    )
  }
}

@MainActor @Observable final class DeskImport {
  private(set) var latest: ImportedDocument?
  private(set) var saved = false
  private(set) var busy = false
  private(set) var problem: String?
  @ObservationIgnored private var owner: String?

  func load(_ account: AccountReader) async {
    if owner != account.owner {
      owner = account.owner
      show(nil)
    }
    guard let owner else { return }
    do {
      let next: ImportedDocument? = try await account.query("documentImports:latest")
      guard account.owner == owner, !busy, !Task.isCancelled else { return }
      if next != latest { show(next) }
    } catch {}
  }

  func follow(_ account: AccountReader, pause: Duration = .seconds(3)) async {
    while !Task.isCancelled {
      await load(account)
      guard account.owner != nil else { return }
      try? await Task.sleep(for: latest?.reading == true ? pause : pause * 10)
    }
  }

  func save(_ account: AccountReader) async {
    guard let latest, let article = latest.articleId else { return }
    await act(account, "Couldn’t save that \(latest.kind). Try again.") {
      try await account.send("savedArticles:save", ["articleId": article])
      self.saved = true
    }
  }

  func dismiss(_ account: AccountReader) async {
    guard let latest else { return }
    await act(account, "Couldn’t dismiss this import. Try again.") {
      try await account.send("documentImports:dismiss", ["importId": latest._id])
      self.show(nil)
    }
  }

  private func act(
    _ account: AccountReader, _ fallback: String, _ work: () async throws -> Void
  ) async {
    guard !busy, let owner = account.owner else { return }
    busy = true
    problem = nil
    defer { busy = false }
    do { try await work() } catch {
      guard account.owner == owner else { return }
      problem = (error as? Refusal)?.reason ?? fallback
    }
  }

  private func show(_ next: ImportedDocument?) {
    if next?._id != latest?._id { saved = false }
    latest = next
    problem = nil
  }
}

struct DeskImportCard: View {
  @Environment(AccountReader.self) private var account
  @ScaledMetric(relativeTo: .title2) private var heading = 26.0
  let model: DeskImport
  let item: ImportedDocument
  let visit: (URL) -> Void
  let choose: () -> Void
  let keyed: Bool

  private var actions: [KeyAction] {
    guard item.status == "ready", !model.busy, let article = item.articleId else { return [] }
    return [
      KeyAction("Start reading", "o") { start(article) },
      KeyAction("Save for later", "s") { if !model.saved { save() } },
    ]
  }

  private func start(_ article: String) {
    Feedback.shared.tap()
    visit(AccountCopy.address(article))
    Task { await model.dismiss(account) }
  }

  private func save() {
    Feedback.shared.tap()
    Task { await model.save(account) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      switch item.status {
      case "ready": ready
      case "failed": failed
      default: reading
      }
      if let problem = model.problem { Problem(problem) }
    }
    .keys(actions, when: keyed)
  }

  private var reading: some View {
    Group {
      top("Reading in your \(item.kind)")
      Capsule().fill(DeskColor.rule).frame(height: 3)
        .overlay(alignment: .leading) {
          GeometryReader { proxy in
            Capsule().fill(DeskColor.ink).frame(width: proxy.size.width * item.share)
          }
        }
        .accessibilityElement()
        .accessibilityLabel("Reading in your \(item.kind)")
        .accessibilityValue(item.share.formatted(.percent.precision(.fractionLength(0))))
      ForEach(item.done, id: \.self) { line in
        Label(line, systemImage: "checkmark").font(.footnote).foregroundStyle(DeskColor.muted)
      }
      Text(item.current).font(.subheadline).foregroundStyle(DeskColor.pencil)
    }
  }

  @ViewBuilder private var ready: some View {
    top("Ready to read")
    if !item.facts.isEmpty {
      Text(item.facts).font(.footnote).foregroundStyle(DeskColor.muted)
    }
    Text(item.opening).font(.subheadline).foregroundStyle(DeskColor.pencil)
    HStack(spacing: 10) {
      if let article = item.articleId {
        Button("Start reading") { start(article) }
          .buttonStyle(DeskButton(primary: true))
        Button(model.saved ? "Saved" : "Save for later", action: save)
          .buttonStyle(DeskButton()).disabled(model.saved)
      }
    }
    .disabled(model.busy).padding(.top, 6)
    dismissal
  }

  @ViewBuilder private var failed: some View {
    let problem = item.problem
    top(problem.heading)
    Text(problem.copy.sentence).font(.subheadline).foregroundStyle(DeskColor.ink)
    Text(
      [problem.copy.detail, "Nothing was added to your library."].compactMap { $0 }
        .joined(separator: " ")
    )
    .font(.subheadline).foregroundStyle(DeskColor.pencil)
    Button("Choose another file") {
      choose()
      Task { await model.dismiss(account) }
    }
    .buttonStyle(DeskButton()).disabled(model.busy).padding(.top, 6)
    dismissal
  }

  private var dismissal: some View {
    Button("Dismiss") { Task { await model.dismiss(account) } }
      .buttonStyle(DeskLink()).disabled(model.busy)
  }

  @ViewBuilder private func top(_ label: String) -> some View {
    Text(label).font(.caption.weight(.medium)).textCase(.uppercase).tracking(0.9)
      .foregroundStyle(DeskColor.muted)
    Text(item.name).font(.system(size: heading, design: .serif)).lineLimit(3)
      .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
    if let author = item.author, !author.trimmed.isEmpty {
      Text(author).font(.subheadline).foregroundStyle(DeskColor.soft)
    }
  }
}
