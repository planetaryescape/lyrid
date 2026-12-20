import SwiftUI
import UIKit

struct OfflineModelSettings: View {
  @Environment(\.openURL) private var openURL
  @State private var offline = OfflineModels.shared
  @State private var confirmingRemoval = false
  @State private var restarting = false
  @State private var checkingApple = false
  @State private var appleAnswered: Bool?
  var body: some View {
    Section {
      if Insights.available {
        VStack(alignment: .leading, spacing: 10) {
          Text("Built-in answers")
          if checkingApple {
            ProgressView("Trying an offline question…")
          } else {
            if let appleAnswered {
              if appleAnswered {
                Label("Ready for offline reading", systemImage: "checkmark.circle")
                  .foregroundStyle(DeskColor.muted)
              } else {
                Problem(
                  "Your device couldn’t answer. Try again or check the offline download."
                )
              }
            }
            Button("Check built-in answers") { checkingApple = true }
              .buttonStyle(DeskButton())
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
        VStack(alignment: .leading, spacing: 8) {
          LabeledContent("Built-in answers", value: offline.appleState)
          if offline.appleNeedsSettings, let url = URL(string: UIApplication.openSettingsURLString)
          {
            Button("Open iOS Settings") { openURL(url) }.buttonStyle(DeskButton())
          }
        }
        .buttonStyle(.borderless)
      }
      VStack(alignment: .leading, spacing: 10) {
        Text("Downloaded answers")
        switch offline.status {
        case .absent:
          Text(
            offline.canResume
              ? "A partial 2.59 GB download is saved on this device. Keep the app open until it finishes."
              : "An optional 2.59 GB download from Hugging Face. Keep the app open until it finishes."
          )
          .foregroundStyle(DeskColor.muted).font(.footnote)
          Button(offline.canResume ? "Resume download" : "Download for offline reading") {
            offline.download()
          }
          .buttonStyle(DeskButton())
          if offline.canResume {
            Button("Start over") { restarting = true }
              .frame(minHeight: 44)
              .question("Start the download again?", isPresented: $restarting) {
                Button("Start over", role: .destructive) { offline.download(startOver: true) }
                Button("Cancel", role: .cancel) {}
              } message: {
                Text(
                  "This drops the partial file and downloads all 2.59 GB again. Your reading and notes stay on this device."
                )
              }
          }
        case .downloading(let percent):
          ProgressView("Downloading \(percent)%", value: Double(percent), total: 100)
          Button("Pause download") { offline.cancel() }.buttonStyle(DeskButton())
        case .verifying, .testing:
          ProgressView(
            offline.status == .verifying ? "Checking the download…" : "Trying an offline question…")
          Button("Cancel") { offline.cancel() }.buttonStyle(DeskButton())
        case .ready, .installed:
          if offline.status == .ready {
            Label("Ready for offline reading", systemImage: "checkmark.circle")
              .foregroundStyle(DeskColor.muted)
          }
          Button("Check offline reading") { offline.test() }.buttonStyle(DeskButton())
          Button("Remove download", role: .destructive) { confirmingRemoval = true }
            .foregroundStyle(DeskColor.loud)
            .frame(minHeight: 44, alignment: .leading)
            .padding(.top, 16)
        case .removing:
          ProgressView("Removing the download…")
        }
        if offline.status != .testing, let problem = offline.problem {
          Problem(problem)
        }
      }
      .buttonStyle(.borderless)
      .question("Remove the offline download?", isPresented: $confirmingRemoval) {
        Button("Remove 2.59 GB download", role: .destructive) { offline.remove() }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "You can download the 2.59 GB file again. Your notes and saved articles stay on this device."
        )
      }
    } header: {
      Text("On this device")
    } footer: {
      Text(
        "Offline questions use the download first, then built-in answers when available. Your notes sync when you reconnect."
      )
      .foregroundStyle(DeskColor.muted)
    }
  }
}
