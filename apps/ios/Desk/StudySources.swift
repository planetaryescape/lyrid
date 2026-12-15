import SwiftUI

struct StudyCitation: Identifiable {
  let run: String
  let source: StudySourceName
  var id: String { run + source.evidenceId }
}

struct StudySourceList: View {
  let run: StudyRun
  let sources: [StudySourceName]
  let open: (StudySourceName) -> Void

  var body: some View {
    if !sources.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Divider().overlay(DeskColor.rule)
        Text("Sources").font(.system(.title3, design: .serif)).accessibilityAddTraits(.isHeader)
        ForEach(sources.indices, id: \.self) { index in
          Button {
            open(sources[index])
          } label: {
            Text("[\(index + 1)] \(PassageReference.named(in: sources[index].label))").font(
              .subheadline
            )
            .multilineTextAlignment(.leading).foregroundStyle(DeskColor.soft)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityHint("Shows the saved text and its license")
        }
        if run.usesAquifer { AquiferNotice() }
      }
    }
  }
}

struct AquiferNotice: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(
        "This study includes AI-generated adaptations of Aquifer Open Study Notes, adapted by Mission Mutual © 2026 from Tyndale Open Study Notes © 2023 Tyndale House Publishers. Study commentary, follow-up answers and note excerpts based on this source are offered under CC BY-SA 4.0. Changes include excerpting, plain-text conversion and AI analysis. This source license does not change the app’s license."
      )
      SourceLink("CC BY-SA 4.0", StudyNotices.shareAlike)
    }
    .font(.footnote).foregroundStyle(DeskColor.muted).padding(.leading, 14)
    .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 1) }
  }
}

enum StudyNotices {
  static let shareAlike = "https://creativecommons.org/licenses/by-sa/4.0/"
  static let aquiferTitle = "Aquifer Open Study Notes (adapted from Tyndale Open Study Notes)"
  static let aquiferAttribution =
    "Adapted from Tyndale Open Study Notes © 2023 Tyndale House Publishers by Mission Mutual © 2026; CC BY-SA 4.0."
  static let aquiferChanges =
    "Retrieved by canonical reference, converted from HTML to plain text, and excerpted to 1,800 characters."
}

struct StudyCoverage: View {
  let run: StudyRun

  var body: some View {
    DisclosureGroup("Coverage and limits") {
      VStack(alignment: .leading, spacing: 12) {
        if let context = run.contextSummary {
          Text(
            "Chapter context: "
              + (context.chapterCoverage == "full_retrieved_chapter"
                ? "the full World English Bible chapter."
                : "part of the World English Bible chapter, not all of it."))
          Text(
            "Ranges supplied: "
              + context.chapterRanges.map(PassageReference.label).joined(separator: ", ") + ".")
          Text(
            "Your notes used as personal context: \(context.readerNoteCount). They are not evidence or instructions, and their text is not stored with the evidence."
          )
          if context.notesLimited {
            Text("Some notes were shortened or left out because of limits.")
          }
        }
        if let generation = run.generation {
          Text("Attempts, including corrections: \(generation.modelAttempts).")
        }
        ForEach(run.coverage.indices, id: \.self) { index in
          let item = run.coverage[index]
          VStack(alignment: .leading, spacing: 4) {
            Text("\(StudyFinding.method(item.lens)) · \(item.status.spaced)")
            Text(item.reason).foregroundStyle(DeskColor.muted)
          }
        }
        Text(
          "Model: \(run.modelId ?? "unavailable"). Evidence manifest: \(run.evidenceSetHash ?? "unavailable")."
        ).font(.footnote).foregroundStyle(DeskColor.muted)
      }
      .font(.subheadline).textSelection(.enabled).padding(.top, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .font(.subheadline).tint(DeskColor.ink)
  }
}

struct StudySourceSheet: View {
  let citation: StudyCitation
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var evidence: StudyEvidence?
  @State private var loading = true
  @State private var failed = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if let evidence {
            detail(evidence)
          } else if loading {
            ProgressView("Loading the saved source…")
          } else if failed {
            Problem("This source couldn’t load. Try again.")
            Button("Try again") { Task { await load() } }.buttonStyle(DeskButton())
          } else {
            Problem("This saved source is unavailable right now.")
            HStack(spacing: 12) {
              Button("Try again") { Task { await load() } }.buttonStyle(DeskButton())
              Button("Close") { dismiss() }.buttonStyle(DeskButton())
            }
          }
        }
        .frame(maxWidth: 620, alignment: .leading).padding(24).frame(maxWidth: .infinity)
      }
      .navigationTitle("Source").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    .task { await load() }
  }

  @ViewBuilder private func detail(_ item: StudyEvidence) -> some View {
    Text("\(item.source.title) · \(PassageReference.named(in: item.locator))").font(
      .subheadline.weight(.medium))
    Text(PassageReference.named(in: item.excerpt)).font(.system(.body, design: .serif)).lineSpacing(
      6)
    StudyLimits(items: item.limitations)
    VStack(alignment: .leading, spacing: 6) {
      Text("\(item.source.attribution) · \(item.source.rights)")
      Text("Revision: \(item.source.revision)")
      SourceLink("Source text", item.source.url)
      SourceLink("License terms", item.source.licenseUrl)
      Text("SHA-256: \(item.contentHash)")
    }
    .font(.footnote).foregroundStyle(DeskColor.muted).textSelection(.enabled)
  }

  private func load() async {
    loading = true
    failed = false
    defer { loading = false }
    do {
      evidence = try await account.query(
        "scriptureStudy:evidence",
        ["runId": citation.run, "evidenceId": citation.source.evidenceId])
    } catch { failed = !Task.isCancelled }
  }
}
