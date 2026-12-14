import Foundation

struct StudySelection: Decodable, Equatable {
  let referenceKey: String
  let startVerseId: String
  let endVerseId: String
  let versificationId: String

  var label: String { PassageReference.label(referenceKey) }
  var arguments: [String: Any] {
    [
      "referenceKey": referenceKey, "startVerseId": startVerseId, "endVerseId": endVerseId,
      "versificationId": versificationId,
    ]
  }
}

extension StudySelection {
  static let limit = 40

  init(from first: StudyVerse, to last: StudyVerse, in story: Story) throws {
    guard let passage = story.passage, first.chapter == last.chapter, first.verse <= last.verse
    else { throw Refusal(reason: "Choose verses in one chapter, from first to last.") }
    let count = last.verse - first.verse + 1
    guard count <= Self.limit else {
      throw Refusal(reason: "Choose at most \(Self.limit) verses.")
    }
    let held = story.studyVerses.filter {
      $0.chapter == first.chapter && (first.verse...last.verse).contains($0.verse)
    }
    guard held.map(\.verse) == Array(first.verse...last.verse),
      let reference = PassageReference(
        "\(passage.book.name) \(first.chapter):\(first.verse)-\(last.verse)")
    else {
      throw Refusal(
        reason: "The World English Bible has no text for one of these verses. Choose other verses.")
    }
    let chapter = "\(passage.book.id).\(first.chapter)"
    self.init(
      referenceKey: reference.key, startVerseId: "\(chapter).\(first.verse)",
      endVerseId: "\(chapter).\(last.verse)", versificationId: "web")
  }

  static func suggested(in story: Story) -> (first: StudyVerse, last: StudyVerse)? {
    let verses = story.studyVerses
    guard let first = verses.first, let last = verses.last else { return nil }
    if first.chapter == last.chapter, last.verse - first.verse < limit,
      (try? StudySelection(from: first, to: last, in: story)) != nil
    {
      return (first, last)
    }
    let here = verses.last { $0.paragraph <= story.position } ?? first
    return (here, here)
  }
}

struct StudyPast: Decodable, Equatable, Identifiable {
  let studyId: String
  let selection: StudySelection
  let activeRunId: String?
  let publishedRunId: String?
  let updatedAt: Double
  var id: String { studyId }

  var detail: String {
    let date = Date(timeIntervalSince1970: updatedAt / 1000)
      .formatted(date: .abbreviated, time: .shortened)
    return (publishedRunId == nil ? "Previous attempt" : "Saved result") + " · " + date
  }
}

struct StudySourceName: Decodable, Equatable {
  let evidenceId: String
  let title: String
  let referenceKey: String
  var label: String {
    referenceKey.isEmpty ? title : "\(title) · \(PassageReference.label(referenceKey))"
  }
}

struct CitedText: Decodable, Equatable {
  let text: String
  let evidenceIds: [String]
}

struct StudyTeaching: Decodable, Equatable {
  struct Application: Decodable, Equatable {
    let principle: CitedText
    let today: String?
    let boundary: CitedText
  }
  let title: String
  let centralReading: CitedText
  let context: CitedText
  let application: Application
}

struct StudyRun: Decodable, Equatable {
  struct Coverage: Decodable, Equatable {
    let lens: String
    let status: String
    let reason: String
    let reviewedSourceIds: [String]
  }
  struct Context: Decodable, Equatable {
    let chapterCoverage: String
    let chapterRanges: [String]
    let readerNoteCount: Int
    let notesLimited: Bool
  }
  struct Generation: Decodable, Equatable {
    let modelAttempts: Int
    let omittedFindings: Int
  }
  let runId: String
  let status: String
  let errorCode: String?
  let modelId: String?
  let outcome: String?
  let coverage: [Coverage]
  let evidenceSetHash: String?
  let teaching: StudyTeaching?
  let teachingState: String?
  let sources: [StudySourceName]
  let contextSummary: Context?
  let generation: Generation?

  var running: Bool { status == "queued" || status == "running" }
  var usesAquifer: Bool {
    coverage.contains { $0.reviewedSourceIds.contains("aquifer-open-study-notes") }
  }

  var omission: String? {
    let left = generation?.omittedFindings ?? 0
    let withheld = teachingState == "omitted"
    guard left > 0 || withheld else { return nil }
    let first =
      left == 0
      ? "The connected teaching could not be verified."
      : left == 1
        ? "One finding was left out because it could not be verified."
        : "\(left) findings were left out because they could not be verified."
    return first
      + (withheld
        ? " Only the verified observations are shown. The connected teaching was withheld." : "")
  }

  func ending(hasResult: Bool) -> String? {
    switch status {
    case "cancelled": return "Study stopped."
    case "failed":
      let reason =
        switch errorCode {
        case "model_output_limit_unavailable":
          "Your deep model can’t limit how much it writes, which a study needs. Choose another deep model in Settings, then start again."
        case "findings_not_verified":
          "The findings could not be verified against their sources. You can try again."
        default: "This study could not finish. You can try again."
        }
      return reason + (hasResult ? " Your previous study is still below." : "")
    default: return nil
    }
  }
}

struct StudyRecord: Decodable, Equatable {
  let studyId: String
  let articleId: String
  let selection: StudySelection
  let sourceHash: String
  let activeRun: StudyRun?
  let publishedRun: StudyRun?
  var running: Bool { activeRun?.running == true }
}

struct StudyFinding: Decodable, Equatable, Identifiable {
  struct Anchor: Decodable, Equatable {
    let verseId: String
    let quote: String
  }
  struct Interpretation: Decodable, Equatable {
    let position: String
    let evidenceIds: [String]
    let limitations: [String]
  }
  struct Related: Decodable, Equatable {
    let evidenceId: String
    let referenceKey: String
    let relation: String
    let explanation: String
  }
  let findingId: String
  let heading: String?
  let lens: String
  let anchor: Anchor
  let observation: String
  let consequence: String
  let interpretations: [Interpretation]
  let evidenceIds: [String]
  let limitations: [String]
  let relatedPassages: [Related]
  var id: String { findingId }

  var method: String { Self.method(lens) }
  static func method(_ lens: String) -> String {
    switch lens {
    case "exegesis": "Words in context"
    case "hermeneutics": "Reading and application"
    case "textual_criticism": "Text and editions"
    case "literary": "Literary shape"
    case "intertextual_canonical": "Connections in Scripture"
    case "reception": "History of interpretation"
    default: lens.spaced
    }
  }
}

struct StudyEvidence: Decodable, Equatable {
  struct Source: Decodable, Equatable {
    let title: String
    let revision: String
    let rights: String
    let licenseUrl: String
    let attribution: String
    let url: String
  }
  let evidenceId: String
  let source: Source
  let locator: String
  let referenceKey: String
  let excerpt: String
  let contentHash: String
  let limitations: [String]
}

struct StudyExtraSource: Decodable, Equatable {
  struct Source: Decodable, Equatable { let title: String }
  let evidenceId: String
  let source: Source
  let referenceKey: String
  var name: StudySourceName {
    StudySourceName(evidenceId: evidenceId, title: source.title, referenceKey: referenceKey)
  }
}

extension String {
  var spaced: String { replacingOccurrences(of: "_", with: " ") }
}
