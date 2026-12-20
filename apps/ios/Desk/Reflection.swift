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
  static let tags = [
    "Changed my mind", "Learned a lot", "Made me think", "Beautifully written", "Useful",
    "Disagree", "Too long", "Want to reread",
  ]
  static let mostTags = 12

  private var prompts: Closing? { Closing(story.prompts) ?? closing }

  var body: some View {
    VStack(alignment: .leading, spacing: 34) {
      Divider()
      VStack(alignment: .leading, spacing: 18) {
        Text("Before you go").font(.system(.title2, design: .serif, weight: .semibold))
          .accessibilityAddTraits(.isHeader)
        if prompts?.form == .narrative {
          prompt("A detail to notice", prompts?.strongest, "What stood out?")
        } else {
          prompt("Strongest point", prompts?.strongest, "What was the strongest point?")
          prompt("Weakest assumption", prompts?.weakest, "What does the argument take for granted?")
          prompt(
            "A credible counterview", prompts?.counterview, "What would a fair critic say?")
        }
        prompt(
          "A question for you", prompts?.question, "What would you need to see to change your mind?"
        )
        if thinking {
          Text("Thinking alongside you…").font(.caption).foregroundStyle(DeskColor.muted)
        }
        if prompts != nil { ReadingSupport.report.font(.footnote) }
        if story.prompts != nil {
          TextField(
            "Write your answer",
            text: Binding(
              get: { story.response ?? "" }, set: { story.response = $0.isEmpty ? nil : $0 }),
            prompt: .quiet("Write your answer"), axis: .vertical
          )
          .font(.system(.body, design: .serif)).lineLimit(2...12)
          .accessibilityLabel("Your answer")
          Divider()
        }
      }
      VStack(alignment: .leading, spacing: 12) {
        Text("Your impression").font(.system(.title2, design: .serif, weight: .semibold))
          .accessibilityAddTraits(.isHeader)
        stars
        labels
        most
        Text("What stayed with you?").font(.headline).padding(.top, 12)
        TextField(
          "In your own words",
          text: Binding(
            get: { story.reflection ?? "" },
            set: { story.reflection = $0.isEmpty ? nil : $0 }),
          prompt: .quiet("In your own words"), axis: .vertical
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
    .modifier(Autosave(value: [story.reflection, story.response]))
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
    .onChange(of: story.rating) { Feedback.shared.tap() }
  }

  private var labels: some View {
    let chosen = story.impressions ?? []
    let all = Self.tags + chosen.filter { !Self.tags.contains($0) }
    return FlowRow(spacing: 8) {
      ForEach(all, id: \.self) { tag in
        let on = chosen.contains(tag)
        Button {
          toggle(tag)
        } label: {
          Text(tag).font(.footnote).padding(.horizontal, 12).frame(minHeight: 36)
            .foregroundStyle(on ? DeskColor.page : DeskColor.soft)
            .background(on ? DeskColor.ink : DeskColor.chip, in: .rect(cornerRadius: 8))
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
        .disabled(!on && chosen.count >= Self.mostTags)
      }
    }.onChange(of: chosen) { Feedback.shared.tap() }
  }

  @ViewBuilder private var most: some View {
    if (story.impressions ?? []).count >= Self.mostTags {
      Text("That’s the most you can choose. Tap one to remove it.").font(.footnote)
        .foregroundStyle(DeskColor.muted)
    }
  }

  private func toggle(_ tag: String) {
    var chosen = story.impressions ?? []
    if let index = chosen.firstIndex(of: tag) {
      chosen.remove(at: index)
    } else {
      chosen.append(tag)
    }
    story.impressions = chosen
    library.save()
  }

  func prompt(_ label: String, _ remark: String?, _ question: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(label).font(.caption.weight(.semibold))
      Text(remark ?? question).font(.system(.callout, design: .serif)).textSelection(.enabled)
    }.foregroundStyle(DeskColor.muted)
  }

  func think() async {
    guard suggestions, closing == nil, story.prompts == nil else { return }
    let lines = story.paragraphs
    let request = MarginThoughts.closingRequest(story)
    let cloud: (() async throws -> Closing)? =
      account.canSuggest(story)
      ? { try MarginThoughts.closing(try await account.suggest(request, in: story)) } : nil
    let device: (() async throws -> Closing)? =
      OfflineModels.shared.available ? { try await Insights.close(lines) } : nil
    guard cloud != nil || device != nil else { return }
    thinking = true
    defer { thinking = false }
    closing = try? await Companion.first(cloud: cloud, device: device).value
  }
}
