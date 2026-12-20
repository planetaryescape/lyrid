import SwiftUI

struct ThemeSwatches: View {
  @State private var look = DeskLook.shared

  @ViewBuilder private func sample(_ theme: DeskTheme) -> some View {
    if let palette = theme.palette {
      letters("Aa", palette)
    } else {
      HStack(spacing: 0) {
        letters("A", .paper)
        letters("a", .night)
      }
    }
  }

  private func letters(_ text: String, _ palette: DeskPalette) -> some View {
    Text(text).foregroundStyle(Color(hex: palette.ink))
      .frame(maxWidth: .infinity, minHeight: 48).background(Color(hex: palette.page))
  }

  var body: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 68), spacing: 12)], spacing: 14) {
      ForEach(DeskTheme.allCases) { theme in
        let chosen = look.theme == theme
        Button {
          look.theme = theme
        } label: {
          VStack(spacing: 6) {
            sample(theme).font(.system(.title3, design: .serif)).clipShape(.rect(cornerRadius: 8))
              .overlay {
                RoundedRectangle(cornerRadius: 8)
                  .strokeBorder(chosen ? DeskColor.ink : DeskColor.rule, lineWidth: chosen ? 2 : 1)
              }
            Text(theme.label).font(.caption)
              .foregroundStyle(chosen ? DeskColor.ink : DeskColor.muted)
          }.contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(theme.label) theme")
        .accessibilityHint(theme == .auto ? "Follows the light or dark setting of your device" : "")
        .accessibilityAddTraits(chosen ? .isSelected : [])
      }
    }.padding(.vertical, 8)
  }
}

struct TypePanel: View {
  @State private var type = ReadingType.shared
  @State private var resetting = false
  @ScaledMetric private var base = 20.0

  var body: some View {
    Section("Theme") { ThemeSwatches() }
    Section("Text") {
      TypeSample(choice: type.choice, size: base * type.choice.scale)
      Picker("Typeface", selection: $type.choice.face) {
        ForEach(Typeface.allCases) { Text($0.label).tag($0) }
      }.followsTheme()
      LabeledContent("Size") {
        Slider(value: $type.choice.scale, in: ReadingType.scales, step: 0.05)
          .frame(maxWidth: 190).tint(DeskColor.track)
          .accessibilityValue(type.choice.scale.formatted(.percent.precision(.fractionLength(0))))
      }
      Picker("Spacing", selection: $type.choice.spacing) {
        Text("Snug").tag(0.16)
        Text("Even").tag(0.32)
        Text("Airy").tag(0.5)
      }.followsTheme()
      Picker("Width", selection: $type.choice.width) {
        Text("Narrow").tag(520.0)
        Text("Even").tag(660.0)
        Text("Wide").tag(800.0)
      }.followsTheme()
      Picker("Paragraphs", selection: $type.choice.indented) {
        Text("Spaced").tag(false)
        Text("Indented").tag(true)
      }.followsTheme()
      Toggle("Justify text", isOn: $type.choice.justified)
      Picker("Drop cap", selection: $type.choice.dropCap) {
        ForEach(DropCap.allCases) { Text($0.label).tag($0) }
      }.followsTheme()
      if type.choice.dropCap != .off {
        Stepper(
          "Drop cap height: \(type.choice.dropLines) lines", value: $type.choice.dropLines,
          in: 2...5)
      }
      Button("Reset text settings") { resetting = true }
        .disabled(type.choice == TypeChoice())
        .question("Reset text settings?", isPresented: $resetting) {
          Button("Reset", role: .destructive) { type.reset() }
          Button("Cancel", role: .cancel) {}
        } message: {
          Text("Returns typeface, size, spacing, width, paragraphs and drop cap to their defaults.")
        }
    }
  }
}

struct TypeSample: View {
  let choice: TypeChoice
  let size: CGFloat

  var body: some View {
    PassageText(
      line: "What stays with us when we close a book? Some of it waits in the margin.",
      choice: choice, size: size, opening: true
    )
    .fixedSize(horizontal: false, vertical: true)
    .padding(.vertical, 8).allowsHitTesting(false)
  }
}

extension Color {
  init(hex: UInt32) {
    self.init(
      red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255)
  }
}
