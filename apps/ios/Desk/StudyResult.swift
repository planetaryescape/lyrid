import SwiftUI

struct StudyResult: View {
  let run: StudyRun
  let findings: [StudyFinding]
  let sources: [StudySourceName]
  let anchor: (String) -> Void
  let open: (StudySourceName) -> Void

  var body: some View {
    if findings.isEmpty { Text(Self.nothing(run.outcome)).font(reading).lineSpacing(6) }
    if let teaching = run.teaching {
      Text(teaching.title).font(.system(.title2, design: .serif))
        .accessibilityAddTraits(.isHeader)
      cited(teaching.centralReading)
      heading("The passage in context")
      cited(teaching.context)
    }
    ForEach(findings) { finding in section(finding) }
    if let teaching = run.teaching {
      Divider().overlay(DeskColor.rule)
      heading("Reading this passage today")
      cited(teaching.application.principle)
      if let today = teaching.application.today { paragraph(today) }
      heading("What this does not mean")
      cited(teaching.application.boundary)
    }
  }

  static func nothing(_ outcome: String?) -> String {
    (outcome == "insufficient_evidence"
      ? "There is not enough verified evidence here for a responsible deeper assessment."
      : "The material reviewed for these verses gave no further finding of substance.")
      + " The coverage below describes what was reviewed, not everything that has been written about this passage."
  }

  private var reading: Font { .system(.body, design: .serif) }

  private func section(_ finding: StudyFinding) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 4) {
        Text(finding.method).font(.footnote).foregroundStyle(DeskColor.muted)
        if let title = finding.heading { heading(title) }
      }
      Button {
        anchor(finding.anchor.verseId)
      } label: {
        VStack(alignment: .leading, spacing: 4) {
          Text("\(PassageReference.label(finding.anchor.verseId)) · World English Bible")
            .font(.footnote)
          Text("“\(finding.anchor.quote)”").font(.system(.callout, design: .serif))
            .multilineTextAlignment(.leading)
        }
        .foregroundStyle(DeskColor.soft).padding(.leading, 14).frame(minHeight: 44)
        .overlay(alignment: .leading) { Rectangle().fill(DeskColor.pencil).frame(width: 2) }
        .contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityHint("Go to this verse in the passage")
      cited(CitedText(text: finding.observation, evidenceIds: finding.evidenceIds))
      paragraph(finding.consequence)
      if !finding.interpretations.isEmpty {
        Text(finding.interpretations.count > 1 ? "Different readings" : "Reading in the sources")
          .font(.subheadline.weight(.medium)).accessibilityAddTraits(.isHeader)
        ForEach(finding.interpretations.indices, id: \.self) { index in
          let item = finding.interpretations[index]
          cited(CitedText(text: item.position, evidenceIds: item.evidenceIds))
          StudyLimits(items: item.limitations)
        }
      }
      StudyLimits(items: finding.limitations)
      ForEach(finding.relatedPassages.indices, id: \.self) { index in
        related(finding.relatedPassages[index], in: finding)
      }
    }
  }

  private func related(_ item: StudyFinding.Related, in finding: StudyFinding) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("\(PassageReference.label(item.referenceKey)) · \(item.relation.spaced)")
        .font(.subheadline)
      cited(CitedText(text: item.explanation, evidenceIds: [item.evidenceId]))
      KeepPassage(
        name: PassageReference.label(item.referenceKey),
        origin: .finding(run: run.runId, finding: finding.findingId), key: item.referenceKey)
    }
    .padding(.leading, 14)
    .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 2) }
  }

  private func heading(_ text: String) -> some View {
    Text(text).font(.system(.title3, design: .serif)).accessibilityAddTraits(.isHeader)
  }

  private func paragraph(_ text: String) -> some View {
    Text(text).font(reading).lineSpacing(6).textSelection(.enabled)
  }

  private func cited(_ text: CitedText) -> some View {
    CitedParagraph(text: text, sources: sources, open: open)
  }
}

struct CitedParagraph: View {
  let text: CitedText
  let sources: [StudySourceName]
  let open: (StudySourceName) -> Void

  private var cited: [(number: Int, source: StudySourceName)] {
    sources.enumerated().filter { text.evidenceIds.contains($0.element.evidenceId) }
      .map { ($0.offset + 1, $0.element) }
  }

  private var missing: Bool {
    text.evidenceIds.contains { id in !sources.contains { $0.evidenceId == id } }
  }

  static func marked(_ text: String, _ numbers: [Int]) -> AttributedString {
    var written = AttributedString(text)
    for number in numbers {
      var mark = AttributedString("[\(number)]")
      mark.link = URL(string: "\(scheme):\(number)")
      mark.underlineStyle = .single
      mark.font = .footnote
      written += AttributedString("\u{00A0}") + mark
    }
    return written
  }

  private static let scheme = "marginalia-source"

  private func follow(_ url: URL) -> OpenURLAction.Result {
    guard url.scheme == Self.scheme,
      let item = cited.first(where: { url.absoluteString == "\(Self.scheme):\($0.number)" })
    else { return .systemAction }
    open(item.source)
    return .handled
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(Self.marked(text.text, cited.map(\.number)))
        .font(.system(.body, design: .serif)).lineSpacing(6).textSelection(.enabled)
        .tint(DeskColor.pencil).environment(\.openURL, OpenURLAction(handler: follow))
        .accessibilityActions {
          ForEach(cited, id: \.number) { item in
            Button("Source \(item.number): \(item.source.label)") { open(item.source) }
          }
        }
      if missing {
        Text("Saved source unavailable").font(.footnote).foregroundStyle(DeskColor.muted)
      }
    }
  }
}

struct StudyLimits: View {
  let items: [String]
  var body: some View {
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(items.indices, id: \.self) { Text(PassageReference.named(in: items[$0])) }
      }.font(.subheadline).foregroundStyle(DeskColor.muted)
    }
  }
}
