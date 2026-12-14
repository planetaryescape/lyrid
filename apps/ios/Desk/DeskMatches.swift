import SwiftUI

struct DeskMatches: View {
  let topic: String
  let notes: [DeskNote]
  let library: Bool
  let visit: (URL) -> Void

  static func library(_ topic: String) -> URL {
    AccountReader.root.appending(path: "library")
      .appending(queryItems: [URLQueryItem(name: "q", value: topic)])
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !notes.isEmpty {
        Rectangle().fill(DeskColor.rule).frame(height: 1).padding(.bottom, 14)
        Text("In your notes").font(.caption.weight(.medium)).textCase(.uppercase).tracking(0.9)
          .foregroundStyle(DeskColor.muted).padding(.bottom, 4)
          .accessibilityAddTraits(.isHeader)
        ForEach(notes) { note in
          Button {
            visit(note.url)
          } label: {
            VStack(alignment: .leading, spacing: 4) {
              Text(note.text).font(.system(.body, design: .serif)).italic()
                .foregroundStyle(DeskColor.soft).lineLimit(2)
              Text(note.caption).font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(1)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.vertical, 6)
          }
          .buttonStyle(DeskLink())
          .accessibilityHint("Opens the article at this place")
        }
      }
      if library {
        Button("See every match in Library") { visit(Self.library(topic)) }
          .buttonStyle(DeskLink())
      }
    }
    .padding(.bottom, 14)
  }
}
