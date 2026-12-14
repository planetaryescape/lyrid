import SwiftUI

extension View {
  func question<Choices: View, Words: View>(
    _ title: String, isPresented: Binding<Bool>, @ViewBuilder actions: @escaping () -> Choices,
    @ViewBuilder message: @escaping () -> Words
  ) -> some View {
    modifier(Asking(open: isPresented, title: title, choices: actions, words: message))
  }

  func question<Choices: View>(
    _ title: String, isPresented: Binding<Bool>, @ViewBuilder actions: @escaping () -> Choices
  ) -> some View {
    question(title, isPresented: isPresented, actions: actions) { EmptyView() }
  }

  func question<Subject, Choices: View, Words: View>(
    _ title: String, isPresented: Binding<Bool>, presenting subject: Subject?,
    @ViewBuilder actions: @escaping (Subject) -> Choices,
    @ViewBuilder message: @escaping (Subject) -> Words
  ) -> some View {
    question(title, isPresented: isPresented) {
      if let subject { actions(subject) }
    } message: {
      if let subject { message(subject) }
    }
  }

  func question<Subject, Choices: View>(
    _ title: String, isPresented: Binding<Bool>, presenting subject: Subject?,
    @ViewBuilder actions: @escaping (Subject) -> Choices
  ) -> some View {
    question(title, isPresented: isPresented, presenting: subject, actions: actions) { _ in
      EmptyView()
    }
  }
}

private struct Asking<Choices: View, Words: View>: ViewModifier {
  @Binding var open: Bool
  let title: String
  @ViewBuilder let choices: () -> Choices
  @ViewBuilder let words: () -> Words
  @State private var chosen: PrimitiveButtonStyleConfiguration?

  func body(content: Content) -> some View {
    content.sheet(isPresented: $open) {
      chosen?.trigger()
      chosen = nil
    } content: {
      QuestionCard(title: title, choices: choices(), words: words()) {
        chosen = $0
        open = false
      }.escape { open = false }
    }
  }
}

private struct QuestionCard<Choices: View, Words: View>: View {
  @State private var asked: (title: String, choices: Choices, words: Words)
  @State private var height = 260.0
  private let choose: (PrimitiveButtonStyleConfiguration) -> Void

  init(
    title: String, choices: Choices, words: Words,
    choose: @escaping (PrimitiveButtonStyleConfiguration) -> Void
  ) {
    _asked = State(initialValue: (title, choices, words))
    self.choose = choose
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        Text(asked.title).font(.system(.title2, design: .serif)).accessibilityAddTraits(.isHeader)
        asked.words.font(.body).foregroundStyle(DeskColor.soft)
        VStack(spacing: 10) { asked.choices }.padding(.top, 10)
          .buttonStyle(QuestionChoice(choose: choose))
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: 520, alignment: .leading).frame(maxWidth: .infinity)
      .padding(.horizontal, 24).padding(.top, 28).padding(.bottom, 16)
      .onGeometryChange(for: Double.self) {
        $0.size.height
      } action: {
        height = $0
      }
    }
    .scrollBounceBehavior(.basedOnSize)
    .foregroundStyle(DeskColor.ink).tint(DeskColor.ink)
    .presentationDetents([.height(height)]).presentationBackground(DeskColor.page)
    .presentationSizing(.form.fitted(horizontal: false, vertical: true))
    .accessibilityElement(children: .contain).accessibilityIdentifier("question")
  }
}

private struct QuestionChoice: PrimitiveButtonStyle {
  let choose: (PrimitiveButtonStyleConfiguration) -> Void

  func makeBody(configuration: Configuration) -> some View {
    Button(role: configuration.role) {
      choose(configuration)
    } label: {
      configuration.label.frame(maxWidth: .infinity)
    }
    .buttonStyle(QuestionLook())
  }
}

private struct QuestionLook: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    let quiet = configuration.role == .cancel
    configuration.label.font(.body.weight(quiet ? .regular : .medium))
      .multilineTextAlignment(.center)
      .foregroundStyle(configuration.role == .destructive ? DeskColor.loud : DeskColor.ink)
      .padding(.horizontal, 20).padding(.vertical, 10).frame(minHeight: 50)
      .background(quiet ? .clear : DeskColor.chip, in: .rect(cornerRadius: 6))
      .contentShape(Rectangle()).opacity(configuration.isPressed ? 0.55 : 1)
  }
}
