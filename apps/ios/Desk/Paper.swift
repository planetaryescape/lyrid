import SwiftUI

extension View {
  func onPaper() -> some View {
    scrollContentBackground(.hidden).background(DeskColor.page.ignoresSafeArea())
      .foregroundStyle(DeskColor.ink)
  }
}

@MainActor enum PaperBar {
  static func dress() {
    let ink = UIColor { UIColor(DeskColor.ink).resolvedColor(with: $0) }
    UINavigationBar.appearance().titleTextAttributes = [.foregroundColor: ink]
    UINavigationBar.appearance().largeTitleTextAttributes = [.foregroundColor: ink]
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

struct PaperField<Field: View>: View {
  let title: String
  private let field: Field

  init(_ title: String, @ViewBuilder field: () -> Field) {
    self.title = title
    self.field = field()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title).font(.subheadline).foregroundStyle(DeskColor.soft).accessibilityHidden(true)
      field.textFieldStyle(.plain).foregroundStyle(DeskColor.ink).accessibilityLabel(title)
        .padding(.horizontal, 14).frame(minHeight: 48)
        .background(DeskColor.surface, in: .rect(cornerRadius: 6))
        .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(DeskColor.rule) }
    }
  }
}

struct Problem: View {
  private let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text).font(.subheadline).foregroundStyle(DeskColor.ink)
      .padding(.leading, 12)
      .overlay(alignment: .leading) { Rectangle().fill(DeskColor.pencil).frame(width: 2) }
      .fixedSize(horizontal: false, vertical: true)
  }
}
