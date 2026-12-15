import SwiftUI

enum ReadingSupport {
  static let address = "marginalia@bhekani.com"
  static let email = URL(string: "mailto:" + address)!

  static var copyAddress: some View {
    Button("Copy email address", systemImage: "doc.on.doc") {
      UIPasteboard.general.string = address
    }
  }

  static var report: some View {
    Menu("Report an answer", systemImage: "flag") {
      Section {
        Link("Email support", destination: email)
        copyAddress
      } footer: {
        Text("Choose what to share. No reading text is attached.")
      }
    }
  }
}
