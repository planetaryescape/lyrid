import SwiftUI

struct IdeaMapPanel: View {
  let panel: IdeaPanel
  let owner: String
  let saved: (IdeaGraph.Reference, String?) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var draft = ""
  @State private var working = false
  @State private var failed = false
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
            TextField("Your note", text: $draft, axis: .vertical).lineLimit(5...15)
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
                  .confirmationDialog(
                    "Remove this link? Both ideas will stay in your notes.",
                    isPresented: $remove, titleVisibility: .visible
                  ) {
                    Button("Remove link", role: .destructive) { save() }
                  }
              } else {
                Button("Keep this link", systemImage: "link") { save() }
                  .buttonStyle(DeskButton(primary: true))
              }
            }
          }
          if working { ProgressView("Saving") }
          if failed {
            Text("Couldn’t confirm the change. Check the map before trying again.")
              .font(.callout).foregroundStyle(DeskColor.muted)
          }
        }.frame(maxWidth: 600, alignment: .leading).padding()
      }
      .disabled(working)
      .onPaper().navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") {
            if plain.isEmpty { dismiss() } else { discard = true }
          }.disabled(working)
            .confirmationDialog(
              "Discard this note?", isPresented: $discard, titleVisibility: .visible
            ) {
              Button("Discard", role: .destructive) { dismiss() }
            }
        }
        if case .compose = panel {
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") { save() }.disabled(working || plain.isEmpty)
          }
        }
      }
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
        Button("Try explaining again") { attempt += 1 }
      } else {
        ProgressView("Looking at both ideas")
      }
    }.task(id: attempt) {
      struct Explanation: Decodable {
        let reason: String?
        let reasons: [IdeaGraph.Reason]?
      }
      explanationFailed = false
      do {
        guard account.owner == owner else { return }
        let response: Explanation = try await account.invoke(
          "action", "actions/explainIdeaEdge:explain", graph.explanationArguments(edge))
        guard !Task.isCancelled, account.owner == owner else { return }
        explanation = response.reason ?? response.reasons?.map(\.text).joined(separator: "\n")
        explanationFailed = explanation == nil
      } catch { if !Task.isCancelled { explanationFailed = true } }
    }
  }

  private func save() {
    guard !working, account.owner == owner else { return }
    working = true
    failed = false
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
      } catch { failed = true }
    }
  }
}
