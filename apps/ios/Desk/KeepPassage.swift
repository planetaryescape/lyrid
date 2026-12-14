import SwiftUI

@MainActor @Observable final class PassageKeep {
  enum Origin: Equatable {
    case finding(run: String, finding: String)
    case annotation(String)

    var arguments: [String: Any] {
      switch self {
      case .finding(let run, let finding): ["runId": run, "findingId": finding]
      case .annotation(let id): ["annotationId": id]
      }
    }
  }

  private(set) var saving = false
  private(set) var kept = false
  private(set) var problem: String?

  func keep(_ key: String, from origin: Origin, _ account: AccountReader) async {
    guard !saving, !kept else { return }
    saving = true
    problem = nil
    defer { saving = false }
    do {
      var args = origin.arguments
      args["referenceKey"] = key
      try await account.send("scriptureKeeps:keep", args)
      kept = true
    } catch {
      problem = (error as? Refusal)?.reason ?? "The passage was not kept. Try again."
    }
  }
}

struct KeepPassage: View {
  let name: String
  let origin: PassageKeep.Origin
  let key: String
  @Environment(AccountReader.self) private var account
  @State private var model = PassageKeep()

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if model.kept {
        Label("Kept", systemImage: "checkmark").font(.subheadline).foregroundStyle(DeskColor.muted)
          .frame(minHeight: 44).accessibilityLabel("\(name) kept")
      } else {
        Button(model.saving ? "Keeping…" : "Keep for later") {
          Task { await model.keep(key, from: origin, account) }
        }.buttonStyle(DeskLink()).disabled(model.saving).accessibilityLabel(
          "Keep \(name) for later")
      }
      if let problem = model.problem { Problem(problem) }
    }
  }
}

struct CitedPassages: View {
  let annotation: String
  private let references: [PassageReference]
  @Environment(AccountReader.self) private var account

  init(text: String, annotation: String) {
    self.annotation = annotation
    references = PassageReference.cited(in: text)
  }

  var body: some View {
    if account.owner != nil, !references.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text("Passages cited in this margin note. These links are not verified study findings.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
        ForEach(references) { reference in
          VStack(alignment: .leading, spacing: 0) {
            Text(reference.label).font(.system(.body, design: .serif))
            KeepPassage(name: reference.label, origin: .annotation(annotation), key: reference.key)
          }
        }
      }
    }
  }
}
