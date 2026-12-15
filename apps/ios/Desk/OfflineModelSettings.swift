import SwiftUI

struct OfflineModelSettings: View {
  @State private var offline = OfflineModels.shared
  @State private var confirmingRemoval = false
  @State private var checkingApple = false
  @State private var appleAnswered: Bool?
  var body: some View {
    Section {
      if Insights.available {
        VStack(alignment: .leading, spacing: 8) {
          Text("Apple Intelligence")
          if checkingApple {
            ProgressView("Trying an offline question…")
          } else {
            if let appleAnswered {
              if appleAnswered {
                Label("Ready for offline reading", systemImage: "checkmark.circle")
                  .foregroundStyle(.secondary)
              } else {
                Text(
                  "Apple Intelligence couldn’t answer. Try again or check Gemma before you go offline."
                )
                .font(.footnote).foregroundStyle(.secondary)
              }
            }
            Button("Check Apple Intelligence") { checkingApple = true }
              .buttonStyle(.bordered)
          }
        }
        .buttonStyle(.borderless)
        .task(id: checkingApple) {
          guard checkingApple else { return }
          defer { checkingApple = false }
          do {
            try await OfflineCheck.apple()
            appleAnswered = true
          } catch {
            if !Task.isCancelled { appleAnswered = false }
          }
        }
      } else {
        LabeledContent("Apple Intelligence", value: offline.appleState)
      }
      VStack(alignment: .leading, spacing: 8) {
        Text("Gemma 4 E2B")
        switch offline.status {
        case .absent:
          Text(
            "An optional 2.59 GB download from Hugging Face. Keep the app open until it finishes."
          )
          .foregroundStyle(.secondary).font(.footnote)
          Button("Download for offline reading") { offline.download() }
            .buttonStyle(.bordered)
        case .downloading(let percent):
          ProgressView("Downloading \(percent)%", value: Double(percent), total: 100)
          Button("Cancel download") { offline.cancel() }
        case .verifying, .testing:
          ProgressView(
            offline.status == .verifying ? "Checking the download…" : "Trying an offline question…")
          Button("Cancel") { offline.cancel() }
        case .ready, .installed:
          if offline.status == .ready {
            Label("Ready for offline reading", systemImage: "checkmark.circle").foregroundStyle(
              .secondary)
          }
          Button("Check offline reading") { offline.test() }
            .buttonStyle(.bordered)
          Button("Remove download", role: .destructive) { confirmingRemoval = true }
        case .removing:
          ProgressView("Removing Gemma…")
        }
        if let problem = offline.problem {
          Text(problem).font(.footnote).foregroundStyle(.secondary)
        }
      }
      .buttonStyle(.borderless)
      .question("Remove Gemma from this device?", isPresented: $confirmingRemoval) {
        Button("Remove 2.59 GB download", role: .destructive) { offline.remove() }
      }
    } header: {
      Text("On this device")
    } footer: {
      Text(
        "Offline questions use Gemma first, then Apple Intelligence when available. Your account notes and dictionary sync when you reconnect."
      )
    }
  }
}
