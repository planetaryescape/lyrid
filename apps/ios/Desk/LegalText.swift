import SwiftUI

struct LegalText: View {
  let page: LegalPage
  @State private var text: Story?
  @State private var failed = false
  @State private var attempt = 0

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        if let text {
          ForEach(text.paragraphs.indices, id: \.self) { index in
            PassageText(
              line: text.paragraphs[index], look: text.looks?[index], choice: ReadingType.shared.choice,
              size: 17, opening: false)
          }
        } else if failed {
          Problem("Couldn’t load this page. Check your connection and try again.")
          Button("Try again") { attempt += 1 }.buttonStyle(DeskButton())
        } else {
          ProgressView("Opening \(page.rawValue.lowercased())")
        }
      }
      .frame(maxWidth: 620, alignment: .leading).padding(24).frame(maxWidth: .infinity)
    }
    .foregroundStyle(DeskColor.ink).background(DeskColor.page.ignoresSafeArea())
    .navigationTitle(page.rawValue).navigationBarTitleDisplayMode(.inline)
    .task(id: attempt) { await load() }
  }

  private func load() async {
    failed = false
    do {
      let (data, reply) = try await URLSession.shared.data(from: page.address)
      guard (reply as? HTTPURLResponse)?.statusCode == 200 else { throw ReaderError.service }
      text = try Story.extract(String(decoding: data, as: UTF8.self), url: page.address)
    } catch { failed = !Task.isCancelled }
  }
}
