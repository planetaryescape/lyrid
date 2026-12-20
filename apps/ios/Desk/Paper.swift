import SwiftUI

@MainActor func gently(_ change: () -> Void) {
  withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .snappy, change)
}

extension View {
  func floating() -> some View {
    background(DeskColor.surface, in: .rect(cornerRadius: 22))
      .overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(DeskColor.rule) }
  }

  func onPaper() -> some View {
    scrollContentBackground(.hidden).background(DeskColor.page.ignoresSafeArea())
      .labelStyle(HangingLabel())
      .disclosureGroupStyle(PaperFold()).foregroundStyle(DeskColor.ink)
  }
}

@MainActor enum PaperBar {
  static func dress() {
    let ink = UIColor { UIColor(DeskColor.ink).resolvedColor(with: $0) }
    let bar = UINavigationBarAppearance()
    bar.configureWithOpaqueBackground()
    bar.backgroundColor = UIColor { UIColor(DeskColor.page).resolvedColor(with: $0) }
    bar.shadowColor = .clear
    bar.titleTextAttributes = [.foregroundColor: ink]
    bar.largeTitleTextAttributes = [
      .foregroundColor: ink, .font: largeTitle, .kern: -0.6,
    ]
    UINavigationBar.appearance().standardAppearance = bar
    UINavigationBar.appearance().compactAppearance = bar
    let top = UINavigationBarAppearance(barAppearance: bar)
    top.configureWithTransparentBackground()
    top.titleTextAttributes = bar.titleTextAttributes
    top.largeTitleTextAttributes = bar.largeTitleTextAttributes
    UINavigationBar.appearance().scrollEdgeAppearance = top
    UISearchTextField.appearance().backgroundColor = UIColor {
      UIColor(DeskColor.chip).resolvedColor(with: $0)
    }
  }

  private static var largeTitle: UIFont {
    let plain = UIFont.systemFont(ofSize: 36, weight: .light)
    let serif = plain.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: 36) }
    return UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: serif ?? plain)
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

struct PaperBlank<Name: View, Words: View, Choices: View>: View {
  private let name: Name
  private let words: Words
  private let choices: Choices

  init(
    @ViewBuilder label: () -> Name, @ViewBuilder description: () -> Words,
    @ViewBuilder actions: () -> Choices
  ) {
    name = label()
    words = description()
    choices = actions()
  }

  var body: some View {
    VStack(spacing: 12) {
      name.labelStyle(BlankLabel()).accessibilityAddTraits(.isHeader)
      words.font(.subheadline).foregroundStyle(DeskColor.muted)
      VStack(spacing: 14) { choices }.padding(.top, 6)
    }
    .multilineTextAlignment(.center)
    .padding(.horizontal, 24).padding(.vertical, 40)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

extension PaperBlank where Words == EmptyView {
  init(@ViewBuilder label: () -> Name, @ViewBuilder actions: () -> Choices) {
    self.init(label: label, description: { EmptyView() }, actions: actions)
  }
}

extension PaperBlank where Name == Label<Text, Image>, Words == Text?, Choices == EmptyView {
  init(_ title: String, systemImage: String, description: Text? = nil) {
    self.init {
      Label(title, systemImage: systemImage)
    } description: {
      description
    } actions: {
      EmptyView()
    }
  }

  init(search text: String) {
    self.init(
      text.trimmed.isEmpty ? "No results" : "No results for “\(text.trimmed)”",
      systemImage: "magnifyingglass", description: Text("Check the spelling, or try other words."))
  }
}

private struct BlankLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(spacing: 14) {
      configuration.icon.font(.system(size: 40, weight: .light)).foregroundStyle(DeskColor.muted)
        .accessibilityHidden(true)
      configuration.title.font(.system(.title2, design: .serif)).foregroundStyle(DeskColor.ink)
    }
  }
}

struct MenuWords: View {
  private let words: String
  init(_ words: String) { self.words = words }

  var body: some View {
    HStack(spacing: 6) {
      Text(words).multilineTextAlignment(.leading)
      Image(systemName: "chevron.up.chevron.down").font(.caption).accessibilityHidden(true)
    }.frame(minHeight: 44).contentShape(Rectangle())
  }
}

struct PaperMenu<Value: Hashable, Choices: View>: View {
  let title: String
  var titled = false
  let shown: String
  @Binding var selection: Value
  @ViewBuilder let choices: Choices

  var body: some View {
    Menu {
      Picker(title, selection: $selection) { choices }.pickerStyle(.inline).labelsHidden()
    } label: {
      HStack {
        if titled {
          Text(title)
          Spacer()
        }
        MenuWords(shown)
      }.contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityLabel(title).accessibilityValue(shown)
  }
}

private struct PickerTheme: ViewModifier {
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let palette = DeskLook.shared.theme.palette ?? (scheme == .dark ? .night : .paper)
    content.id(palette.ink)
  }
}

extension Picker {
  @MainActor func followsTheme() -> some View { modifier(PickerTheme()) }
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
    VStack(alignment: .leading, spacing: 4) {
      Text(text).font(.subheadline).foregroundStyle(DeskColor.ink)
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Rectangle().fill(DeskColor.pencil).frame(width: 2) }
        .fixedSize(horizontal: false, vertical: true)
      WayOnButton(text)
    }
  }
}

struct HangingLabel: LabelStyle {
  @Environment(\.dynamicTypeSize) private var size

  func makeBody(configuration: Configuration) -> some View {
    if size.isAccessibilitySize {
      HStack(alignment: .firstTextBaseline, spacing: 14) {
        configuration.icon.accessibilityHidden(true)
        configuration.title.multilineTextAlignment(.leading)
      }
    } else {
      Label(configuration)
    }
  }
}

struct SnugLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 10) {
      configuration.icon.accessibilityHidden(true)
      configuration.title.lineLimit(1).fixedSize()
    }
  }
}

struct PaperFold: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        gently { configuration.isExpanded.toggle() }
      } label: {
        HStack(spacing: 12) {
          configuration.label.multilineTextAlignment(.leading)
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
            .foregroundStyle(DeskColor.muted)
            .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
            .accessibilityHidden(true)
        }.frame(minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(configuration.isExpanded ? "Open" : "Folded")
      if configuration.isExpanded { configuration.content }
    }
  }
}

struct RoomyButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(minWidth: 44, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
      .opacity(configuration.isPressed ? 0.55 : enabled ? 1 : 0.5)
  }
}

struct RoomyIcon: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label.labelStyle(.iconOnly)
      .frame(width: 44, height: 44).contentShape(Rectangle())
      .opacity(configuration.isPressed ? 0.55 : enabled ? 1 : 0.5)
  }
}
