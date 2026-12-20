import SwiftUI

struct ReaderServerPicker: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(AccountReader.self) private var account
  @State private var address = ""
  @State private var checking: ReaderServer?
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      PaperForm {
        Section {
          TextField("https://read.example.org", text: $address)
            .keyboardType(.URL).plainInput()
            .onSubmit { choose() }
            .onChange(of: address) { problem = nil }
          if let checking {
            ProgressView("Checking \(checking.origin)…")
          } else {
            Button("Use this server", action: choose).disabled(address.trimmed.isEmpty)
          }
          if let problem { Problem(problem) }
        } header: {
          Text("Reader address")
        } footer: {
          Text("Enter the web address of a Marginalia server you trust. You’ll sign in with your email and password. Each server keeps its own library.")
        }
        if account.server != .hosted {
          Section {
            Button("Use \(ReaderServer.hosted.origin)") { checking = .hosted }
          }
        }
      }
      .disabled(checking != nil)
      .navigationTitle("Choose a server")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            checking = nil
            dismiss()
          }
        }
      }
      .task(id: checking) {
        guard let candidate = checking else { return }
        do {
          try await account.select(candidate)
          dismiss()
        } catch {
          guard !Task.isCancelled else { return }
          problem = error.told("Couldn’t reach this server. Check the address and your connection.")
          checking = nil
        }
      }
    }
    .tint(DeskColor.ink)
  }

  private func choose() {
    guard let server = ReaderServer.entered(address) else {
      problem = "Enter an HTTPS address without a page path or sign-in details."
      return
    }
    problem = nil
    checking = server
  }
}
