import SwiftUI

struct ReadingLicenses: View {
  @State private var notices = ""

  var body: some View {
    ScrollView {
      Text(notices).font(.footnote).textSelection(.enabled)
        .frame(maxWidth: 640, alignment: .leading).padding()
    }
    .onPaper()
    .navigationTitle("Open source licenses")
    .navigationBarTitleDisplayMode(.inline)
    .task {
      do {
        notices = try ["ReadingLicenses", "OpenEnglishWordnet"].map { file in
          guard let url = Bundle.main.url(forResource: file, withExtension: "txt")
          else { throw CocoaError(.fileNoSuchFile) }
          return try String(contentsOf: url, encoding: .utf8)
        }.joined(separator: "\n\n")
      } catch {
        notices = "Couldn’t open the licenses. Contact marginalia@bhekani.com for a copy."
      }
    }
  }
}
