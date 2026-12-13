import SwiftUI

extension View {
  func onPaper() -> some View {
    scrollContentBackground(.hidden).background(DeskColor.page.ignoresSafeArea())
  }
}

struct PaperList<Rows: View>: View {
  private let plain: Bool
  private let rows: Rows

  init(plain: Bool = false, @ViewBuilder rows: () -> Rows) {
    self.plain = plain
    self.rows = rows()
  }

  var body: some View {
    List { Group { rows }.listRowBackground(plain ? Color.clear : DeskColor.surface) }
      .onPaper()
  }
}

struct PaperForm<Rows: View>: View {
  private let rows: Rows

  init(@ViewBuilder rows: () -> Rows) { self.rows = rows() }

  var body: some View {
    Form { Group { rows }.listRowBackground(DeskColor.surface) }.onPaper()
  }
}

struct PaperSwitch: ToggleStyle {
  func makeBody(configuration: Configuration) -> some View {
    Toggle(isOn: configuration.$isOn) { configuration.label }
      .toggleStyle(.switch).tint(DeskColor.track)
  }
}
