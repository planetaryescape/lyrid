import SwiftUI

struct Autosave<Value: Equatable>: ViewModifier {
  let value: Value
  @Environment(Library.self) var library
  @State private var job: Task<Void, Never>?

  func body(content: Content) -> some View {
    content
      .onChange(of: value) {
        job?.cancel()
        job = Task {
          guard (try? await Task.sleep(for: .milliseconds(700))) != nil else { return }
          library.save()
        }
      }
      .onDisappear {
        job?.cancel()
        library.save()
      }
  }
}

struct Reflection: View {
  @Binding var story: Story
  @Binding var closing: Closing?
  let finish: () -> Void
  @Environment(Library.self) var library
  @Environment(AccountReader.self) private var account
  @AppStorage("marginSuggestions") private var suggestions = true
  @State private var thinking = false

  static let ratings = ["Not for me", "Meh", "Fine", "Good", "Loved it"]

  var body: some View {
    VStack(alignment: .leading, spacing: 34) {
      Divider()
      VStack(alignment: .leading, spacing: 18) {
        Text("Before you go").font(.system(.title2, design: .serif, weight: .semibold))
          .accessibilityAddTraits(.isHeader)
        prompt("Strongest point", closing?.strongest, "What was the strongest point?")
        prompt("Weakest assumption", closing?.weakest, "What does the argument take for granted?")
        prompt(
          "A credible counterview", closing?.counterview, "What would a fair critic say?")
        prompt(
          "A question for you", closing?.question, "What would you need to see to change your mind?"
        )
        if thinking {
          Text("Thinking alongside you…").font(.caption).foregroundStyle(DeskColor.muted)
        }
      }
      VStack(alignment: .leading, spacing: 12) {
        Text("Your impression").font(.system(.title2, design: .serif, weight: .semibold))
          .accessibilityAddTraits(.isHeader)
        stars
        Text("What stayed with you?").font(.headline).padding(.top, 12)
        TextField(
          "In your own words",
          text: Binding(
            get: { story.reflection ?? "" },
            set: { story.reflection = $0.isEmpty ? nil : $0 }), axis: .vertical
        )
        .font(.system(.body, design: .serif)).lineLimit(2...12)
        .accessibilityLabel("What stayed with you?")
        Divider()
      }
      Button(
        story.finished ? "Mark unread" : "Done",
        systemImage: story.finished ? "arrow.uturn.backward" : "checkmark", action: finish
      ).buttonStyle(DeskButton(primary: true)).frame(maxWidth: .infinity)
    }
    .padding(.vertical, 24)
    .modifier(Autosave(value: story.reflection))
    .task { await think() }
  }

  var stars: some View {
    HStack(spacing: 0) {
      ForEach(1...Self.ratings.count, id: \.self) { value in
        Button {
          story.rating = story.rating == value ? nil : value
          library.save()
        } label: {
          Image(systemName: value <= (story.rating ?? 0) ? "star.fill" : "star")
            .font(.title3).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(value <= (story.rating ?? 0) ? DeskColor.ink : DeskColor.muted)
        .accessibilityLabel(
          "\(value) \(value == 1 ? "star" : "stars"), \(Self.ratings[value - 1])"
        )
        .accessibilityAddTraits(story.rating == value ? .isSelected : [])
      }
      if let rating = story.rating, Self.ratings.indices.contains(rating - 1) {
        Text(Self.ratings[rating - 1]).font(.subheadline).foregroundStyle(DeskColor.muted)
          .padding(.leading, 8).accessibilityHidden(true)
      }
    }
    .sensoryFeedback(.selection, trigger: story.rating)
  }

  func prompt(_ label: String, _ remark: String?, _ question: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(label).font(.caption.weight(.semibold))
      Text(remark ?? question).font(.system(.callout, design: .serif)).textSelection(.enabled)
    }.foregroundStyle(DeskColor.muted)
  }

  func think() async {
    guard closing == nil else { return }
    let lines = story.paragraphs
    let request = MarginThoughts.closingRequest(story)
    let cloud: (() async throws -> Closing)? =
      suggestions && account.canAnswer(story)
      ? { try MarginThoughts.closing(try await account.companion(request)) } : nil
    let device: (() async throws -> Closing)? =
      Insights.available ? { try await Insights.close(lines) } : nil
    guard cloud != nil || device != nil else { return }
    thinking = true
    defer { thinking = false }
    closing = try? await Companion.first(cloud: cloud, device: device).value
  }
}
