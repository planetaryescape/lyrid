import SwiftUI

struct ThreadCard: View {
  @Binding var story: Story
  let id: String
  let conversations: Conversations
  var quoted = false
  let jump: (Int) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.openURL) private var openURL
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  var composing: FocusState<String?>.Binding?
  @FocusState private var focusedThread: String?
  @State private var followUp = ""
  @State private var copied = false
  @State private var deleting = false

  static func place(_ id: String) -> String { "answer " + id }
  static func compose(_ id: String) -> String { "follow-up " + id }

  private var thread: AnswerThread? { story.threads?.first { $0.id == id } }
  private var live: Conversations.Live? { conversations.live[id] }
  private var working: Bool { conversations.working(id) }

  private func canContinue(_ thread: AnswerThread) -> Bool {
    if thread.onDevice { return OfflineModels.shared.available }
    if thread.localOnly == true {
      let planOK =
        account.canUsePlan(story) && account.plan.active?.id != nil
        && account.plan.active?.id == thread.planRegistration
      return planOK || (OfflineModels.shared.available && thread.allowsDevice(for: thread.turns))
    }
    return (!deviceOnly && account.canAsk(story)) || OfflineModels.shared.available
  }

  private func suggestions(for mode: AnswerThread.Mode) -> [String] {
    switch mode {
    case .define: ["Why this meaning?", "Another use"]
    case .explain, .simplify: ["An example", "What changed?"]
    case .ask, .article: ["Find evidence", "Test the claim"]
    }
  }

  var body: some View {
    if let thread {
      Section {
        VStack(alignment: .leading, spacing: 14) {
          if quoted, !thread.selection.isEmpty { quote(thread) }
          if let question = thread.question {
            Text(question).font(.body.weight(.medium)).accessibilityAddTraits(.isHeader)
          }
          let turns = live?.history ?? thread.turns
          ForEach(turns.indices, id: \.self) { index in
            if turns[index].answers {
              answer(turns[index].content).accessibilityIdentifier("margin.reply.\(index)")
            } else {
              Divider()
              Text(turns[index].content).font(.body.weight(.medium))
            }
          }
          if let live {
            reply(live)
          } else if thread.turns.isEmpty {
            Text("Not answered yet").font(.subheadline).foregroundStyle(DeskColor.muted)
          }
          actions(thread)
        }
        .padding(.vertical, 6).id(Self.place(id))
        if live == nil || live?.blocked == true, !thread.turns.isEmpty, canContinue(thread) {
          question(thread)
        }
      } header: {
        Text(
          thread.label
            + (!thread.kept ? "" : thread.refused == true ? " · kept on this device" : " · kept"))
      }
      .question(
        thread.kept ? "Delete this kept answer?" : "Delete this answer?", isPresented: $deleting
      ) {
        Button("Delete", role: .destructive) { drop(thread) }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          thread.kept
            ? "This deletes it from your notes."
            : "This removes the conversation from this passage.")
      }
    }
  }

  private func quote(_ thread: AnswerThread) -> some View {
    Button {
      if let paragraph = thread.paragraph { jump(paragraph) }
    } label: {
      Text(thread.selection).font(.system(.subheadline, design: .serif)).italic().lineLimit(3)
        .multilineTextAlignment(.leading).foregroundStyle(DeskColor.soft)
    }
    .buttonStyle(.plain).disabled(thread.paragraph == nil)
    .accessibilityHint("Goes to this passage")
  }

  private func answer(_ text: String) -> some View {
    AnswerView(
      text: text,
      jump: { paragraph in if let index = story.native(paragraph) { jump(index) } },
      visit: visit)
  }

  @ViewBuilder private func reply(_ live: Conversations.Live) -> some View {
    if !live.text.isEmpty { answer(live.text) }
    if live.working {
      HStack(spacing: 10) {
        ProgressView()
        Text(live.text.isEmpty ? "Reading" : "Writing").foregroundStyle(DeskColor.muted)
      }.font(.subheadline).accessibilityElement(children: .combine)
    }
    if let problem = live.problem {
      Problem(problem)
      if !live.blocked && account.plan.active?.status == .limit {
        HStack(spacing: 12) {
          Button("Manage usage") { openURL(PlanSession.usage) }.buttonStyle(DeskButton())
          Button("Try again") {
            try? account.plan.edit { $0.status = .ready }
            if let thread { again(thread) }
          }.buttonStyle(DeskButton())
        }
      }
    }
  }

  private func actions(_ thread: AnswerThread) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      if let source = live?.modelName ?? thread.modelName
        ?? (thread.onDevice ? "Answered on this device" : nil)
      {
        Text(source).font(.caption).foregroundStyle(DeskColor.muted)
      }
      HStack(spacing: 4) {
        if working {
          Button("Stop") { conversations.stop(id) }.buttonStyle(RoomyButton())
        } else {
          if !thread.turns.isEmpty && (live == nil || live?.blocked == true) {
            if thread.kept {
              Text("Kept").foregroundStyle(DeskColor.soft).padding(.trailing, 8)
            } else {
              Button(thread.localOnly == true ? "Keep on device" : "Keep") { keep(thread) }
                .buttonStyle(RoomyButton()).padding(.trailing, 8)
            }
          }
          Spacer(minLength: 0)
          if !thread.turns.isEmpty {
            ReadingSupport.report.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
          }
          if !thread.copiesNote && live?.blocked != true {
            icon(
              live == nil && !thread.turns.isEmpty ? "Answer again" : "Try again",
              "arrow.counterclockwise"
            ) {
              again(thread)
            }
          }
          if !thread.turns.isEmpty {
            icon(copied ? "Copied" : "Copy answer", copied ? "checkmark" : "doc.on.doc") {
              UIPasteboard.general.string = thread.transcript
              copied = true
            }
          }
          Menu {
            Button("Delete answer", systemImage: "trash", role: .destructive) {
              if thread.kept || thread.turns.count > 1 { deleting = true } else { drop(thread) }
            }
          } label: {
            Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
              .accessibilityLabel("More answer actions")
          }
          .buttonStyle(.plain)
        }
      }
    }
    .font(.subheadline)
  }

  private func icon(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
    Button(title, systemImage: symbol, action: action).buttonStyle(RoomyIcon())
  }

  private func question(_ thread: AnswerThread) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      if followUp.trimmed.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 8) {
            ForEach(suggestions(for: thread.mode), id: \.self) { prompt in
              Button(prompt) {
                begin(thread, history: thread.turns + [.reader(prompt)])
              }
              .font(.footnote).foregroundStyle(DeskColor.soft)
              .padding(.horizontal, 10).frame(minHeight: 36)
              .background(DeskColor.chip, in: .rect(cornerRadius: 6))
              .buttonStyle(.plain)
            }
          }
        }.scrollIndicators(.hidden)
      }
      HStack {
        TextField(
          "Ask a follow-up", text: $followUp, prompt: .quiet("Ask a follow-up"), axis: .vertical
        )
        .lineLimit(1...5).focused(composing ?? $focusedThread, equals: id)
        .accessibilityIdentifier("margin.question")
        Button(thread.onDevice ? "Ask on device" : "Send", systemImage: "arrow.up.circle.fill") {
          let asked = followUp.trimmed
          followUp = ""
          begin(thread, history: thread.turns + [.reader(asked.clipped(to: 12_000))])
        }
        .font(.title2).buttonStyle(RoomyIcon()).disabled(followUp.trimmed.isEmpty)
      }
    }
    .id(Self.compose(id))
    .onAppear { if followUp.isEmpty { followUp = thread.asked ?? "" } }
    .onChange(of: followUp) {
      guard live == nil || live?.blocked == true else { return }
      var typed = thread
      typed.asked = followUp.isEmpty ? nil : followUp
      story.put(typed)
    }
  }

  private func keep(_ thread: AnswerThread) {
    var kept = thread
    kept.kept = true
    kept.dirty = thread.localOnly != true
    story.put(kept)
    library.save()
  }

  private func again(_ thread: AnswerThread) {
    let turns = live?.history ?? thread.turns
    begin(thread, history: turns.last?.answers == true ? Array(turns.dropLast()) : turns)
  }

  private func begin(_ thread: AnswerThread, history: [AnswerThread.Turn]) {
    copied = false
    conversations.begin(thread, history: history, in: story, library: library, account: account)
  }

  private func drop(_ thread: AnswerThread) {
    conversations.forget(thread.id)
    story.drop(thread)
    library.save()
  }
}

struct ThreadNote: View {
  let thread: AnswerThread
  let working: Bool
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 3) {
        Text(
          thread.turns.isEmpty && !working
            ? "Your question · not answered yet"
            : thread.source + " · " + thread.label + (thread.kept ? " · kept" : "")
        ).font(.caption).foregroundStyle(DeskColor.muted)
        Text(working ? "Writing" : thread.preview.isEmpty ? thread.title : thread.preview)
          .font(.system(.footnote, design: .serif)).foregroundStyle(DeskColor.pencil)
          .lineLimit(3).multilineTextAlignment(.leading)
      }
      .padding(.leading, 14).frame(maxWidth: .infinity, alignment: .leading)
      .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 2) }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityElement(children: .combine)
    .accessibilityHint("Opens this answer")
  }
}

struct AnswerSettings: View {
  @AppStorage(AnswerOptions.lengthKey) private var length = AnswerOptions.Length.standard
  @AppStorage(AnswerOptions.levelKey) private var level = AnswerOptions.Level.balanced
  @AppStorage(AnswerOptions.depthKey) private var depth = AnswerOptions.Depth.quick
  @AppStorage(AnswerOptions.webKey) private var web = AnswerOptions.Web.deep

  var body: some View {
    Picker("Length", selection: $length) {
      ForEach(AnswerOptions.Length.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
    }.followsTheme()
    Picker("Reading level", selection: $level) {
      ForEach(AnswerOptions.Level.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
    }.followsTheme()
    Picker("Depth", selection: $depth) {
      ForEach(AnswerOptions.Depth.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
    }.followsTheme()
    Picker("Search the web", selection: $web) {
      ForEach(AnswerOptions.Web.allCases, id: \.self) { Text($0.label).tag($0) }
    }.followsTheme()
  }
}

struct AskField: View {
  let prompt: String
  @Binding var text: String
  var calls = 0
  let send: (String) -> Bool
  @State private var tuning = false
  @FocusState private var writing: Bool
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    TextField(
      prompt, text: $text, prompt: .quiet(size.isAccessibilitySize ? "Your question" : prompt),
      axis: .vertical
    ).lineLimit(1...6).accessibilityLabel(prompt).focused($writing)
      .onChange(of: calls) { writing = true }
    HStack {
      Button("Ask") {
        writing = false
        if send(text.trimmed) { text = "" }
      }
      .buttonStyle(DeskButton(primary: true)).disabled(text.trimmed.isEmpty)
      Spacer()
      Button("Answer options", systemImage: "slider.horizontal.3") { tuning.toggle() }
        .buttonStyle(RoomyIcon()).accessibilityValue(tuning ? "Shown" : "Hidden")
    }
    if tuning { AnswerSettings() }
  }
}
