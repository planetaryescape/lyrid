import SwiftUI

enum ReadingSupport {
  static let address = "marginalia@bhekani.com"
  static let email = URL(string: "mailto:" + address)!
  static let reportEmail = email.appending(queryItems: [
    URLQueryItem(name: "subject", value: "Report a Marginalia answer")
  ])

  static var copyAddress: some View {
    Button("Copy email address", systemImage: "doc.on.doc") {
      UIPasteboard.general.string = address
    }
  }

  private static var reportLabel: some View {
    Label("Report an answer", systemImage: "flag")
      .frame(minWidth: 44, minHeight: 44)
      .contentShape(Rectangle())
  }

  @ViewBuilder private static var reportActions: some View {
    Link("Email support", destination: reportEmail)
    copyAddress
  }

  private static let privacy = "Choose what to share. No reading text is attached."

  static var report: some View {
    Menu {
      Section { reportActions } footer: { Text(privacy) }
    } label: { reportLabel }
  }

  static var reportRow: some View {
    DisclosureGroup {
      Text(privacy).font(.footnote).foregroundStyle(DeskColor.soft)
      reportActions
    } label: { reportLabel }
  }
}
