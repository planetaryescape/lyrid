import SwiftUI

struct ReaderServerPicker: View {
  @Environment(\.dismiss) private var dismiss
  @State private var address = ""
  @State private var problem: String?
  let select: (ReaderServer) -> Bool

  var body: some View {
    NavigationStack {
      PaperForm {
        Section {
          TextField("https://reader.example.com", text: $address)
            .keyboardType(.URL).plainInput()
            .onSubmit { choose(address) }
          Button("Use this server") { choose(address) }.disabled(address.trimmed.isEmpty)
          if let problem { Problem(problem) }
        } header: {
          Text("Reader address")
        } footer: {
          Text("Use the website where you read Marginalia. Only choose a server you trust with your password and library. Custom servers use password sign-in.")
        }
        Section {
          Button("Use \(ReaderServer.hosted.origin)") { choose(ReaderServer.hosted.origin) }
        }
      }
      .navigationTitle("Choose a server")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
    }
  }

  private func choose(_ address: String) {
    guard let server = ReaderServer(address) else {
      problem = "Enter an HTTPS address without a path, query, or login details."
      return
    }
    guard select(server) else {
      problem = "Sign out before changing servers."
      return
    }
    dismiss()
  }
}
