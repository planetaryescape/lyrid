import SwiftUI

struct IdeaMapPanel: View {
  let panel: IdeaPanel
  let owner: String
  let saved: (IdeaGraph.Reference, String?) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var draft = ""
  @State private var working = false
  @State private var saveProblem: String?
  @State private var discard = false
  @State private var remove = false
  @State private var explanation: String?
  @State private var explanationFailed = false
  @State private var attempt = 0
  @FocusState private var focused: Bool

  private var plain: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          switch panel {
          case .compose(let node, let prompt):
            Text(prompt ?? node.label).font(.system(.body, design: .serif))
              .foregroundStyle(DeskColor.muted).lineLimit(6)
            TextField("Your note", text: $draft, prompt: .quiet("Your note"), axis: .vertical)
              .lineLimit(5...15)
              .focused($focused).task { focused = true }
              .padding().background(DeskColor.chip, in: .rect(cornerRadius: 14))
          case .connection(let graph, let edge, let explain):
            if let a = graph.node(edge.a), let b = graph.node(edge.b) {
              Text(a.label).font(.system(.title3, design: .serif))
              Image(systemName: "link").foregroundStyle(DeskColor.muted).accessibilityHidden(true)
              Text(b.label).font(.system(.title3, design: .serif))
              Divider()
              if edge.needsAi && !explain && attempt == 0 {
                Button("Why these connect") { attempt += 1 }
              } else if edge.needsAi {
                reason(graph, edge)
              } else {
                ForEach(edge.reasons.indices, id: \.self) { index in Text(edge.reasons[index].text)
                }
              }
              if edge.linked {
                Button("Remove link", role: .destructive) { remove = true }
                  .buttonStyle(DeskButton())
                  .question(
                    "Remove this link?",
                    isPresented: $remove
                  ) {
                    Button("Remove link", role: .destructive) { save() }
                    Button("Cancel", role: .cancel) {}
                  } message: {
                    Text("Both ideas stay in your notes.")
                  }
              } else {
                Button("Keep this link", systemImage: "link") { save() }
                  .buttonStyle(DeskButton(primary: true))
              }
            }
          }
          if working { ProgressView("Saving") }
          if let saveProblem {
            RetryRow(message: saveProblem) { save() }
          }
        }.frame(maxWidth: 600, alignment: .leading).padding().frame(maxWidth: .infinity)
      }
      .disabled(working)
      .onPaper().navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") {
            if plain.isEmpty { dismiss() } else { discard = true }
          }.disabled(working)
            .question(
              "Discard this note?", isPresented: $discard
            ) {
              Button("Discard", role: .destructive) { dismiss() }
              Button("Keep writing", role: .cancel) {}
            }
        }
        if case .compose = panel {
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") { save() }.disabled(working || plain.isEmpty)
          }
        }
      }
      .escape({ if !working { if plain.isEmpty { dismiss() } else { discard = true } } }, when: !discard)
    }
    .interactiveDismissDisabled(working || !plain.isEmpty)
  }

  private var title: String {
    switch panel {
    case .compose(_, let prompt): prompt == nil ? "Connected note" : "Reply"
    case .connection(_, let edge, let explain):
      !explain || edge.reasons.isEmpty ? "Connect ideas" : "Why these connect"
    }
  }

  private func reason(_ graph: IdeaGraph, _ edge: IdeaGraph.Edge) -> some View {
    Group {
      if let explanation {
        Text(explanation).textSelection(.enabled)
      } else if explanationFailed {
        RetryRow(message: "Couldn’t explain this link. Try again.") { attempt += 1 }
      } else {
        ProgressView("Looking at both ideas")
      }
    }.task(id: attempt) {
      explanationFailed = false
      do {
        guard account.owner == owner else { return }
        let response: IdeaGraph.Explanation = try await account.invoke(
          "action", "actions/explainIdeaEdge:explain", graph.explanationArguments(edge))
        guard !Task.isCancelled, account.owner == owner else { return }
        explanation = response.text
        explanationFailed = explanation == nil
      } catch { if !Task.isCancelled { explanationFailed = true } }
    }
  }

  private func save() {
    guard !working, account.owner == owner else { return }
    working = true
    saveProblem = nil
    Task {
      defer { working = false }
      do {
        guard account.owner == owner else { return }
        switch panel {
        case .compose(let node, let prompt):
          var args = [
            "from": node.key, "content": AccountReader.noteHTML(plain), "contentPlain": plain,
          ]
          args["prompt"] = prompt
          let key: String = try await account.mutate("ideaLinks:writeConnected", args)
          if account.owner == owner { saved(node.reference, key) }
        case .connection(let graph, let edge, _):
          guard let current = graph.current else { throw ReaderError.empty }
          if edge.linked {
            try await account.send("ideaLinks:unlink", ["a": edge.a, "b": edge.b])
          } else {
            try await account.send("ideaLinks:link", ["from": edge.a, "to": edge.b])
          }
          if account.owner == owner { saved(current.reference, nil) }
        }
      } catch {
        saveProblem = error.told("Couldn’t confirm the change. Check the map before trying again.")
      }
    }
  }
}
