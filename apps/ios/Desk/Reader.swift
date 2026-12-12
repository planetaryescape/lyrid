import SwiftUI

struct Passage: Identifiable {
  let id: Int
}

struct Draft: Hashable {
  var question = ""
  var asked = ""
  var answer = ""
}

struct Reader: View {
  @Binding var story: Story
  var startAt: Int? = nil
  var changeChapter: (Story) -> Void
  var openAccount: (URL) -> Void
  @Environment(\.scenePhase) var phase
  @State var visibleCells = [Int: Range<Int>]()
  var readingText: Bool { !scrolling && !summary && !style && !chapters && passage == nil }
  @State var lastActivity = Date()
  @Environment(AccountReader.self) private var account
  @AppStorage("marginSuggestions") private var suggestions = true
  @State private var voiceStart: Int?
  @State private var chapters = false
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @Environment(\.dismiss) var dismiss
  @AppStorage("serif") private var serif = true
  @AppStorage("scale") private var scale = 1.0
  @AppStorage("warm") private var warm = false
  @ScaledMetric private var base = 20.0
  @State private var top: Int?
  @State private var passage: Passage?
  @State private var style = false
  @State private var follow = false
  @State private var summary = false
  @State private var returnTo: Int?
  @State private var place = 0
  @State private var moved = false
  @State private var scrolling = false
  @State private var placed = false
  @State private var drafts = [Int: Draft]()
  @State private var considered = Set<Int>()
  @State private var closing: Closing?

  private var paper: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 22) {
        header.id(-1)
        ForEach(story.paragraphs.indices, id: \.self) { index in
          paragraph(index).id(index)
        }
        Reflection(story: $story, closing: $closing, finish: finish)
          .id(story.paragraphs.count)
      }
      .scrollTargetLayout().frame(maxWidth: 660).padding(.horizontal, 23).padding(.vertical, 16)
    }
    .background(warm ? Color.orange.opacity(0.08) : .clear)
    .scrollPosition(id: $top, anchor: .top)
    .scrollDismissesKeyboard(.interactively)
  }

  private var scrollingPaper: some View {
    paper
      .onScrollPhaseChange { _, phase in
        if phase == .interacting {
          follow = false
          scrolling = true
        }
        if phase == .idle && scrolling {
          scrolling = false
          remember()
        }
      }
      .onChange(of: top) { _, value in
        if scrolling, let value {
          lastActivity = Date()
          place = value
          moved = true
        }
      }
      .onAppear {
        guard !placed else { return }
        placed = true
        if startAt != nil && player.story?.id == story.id && startAt == player.index {
          follow = true
        }
        let start = startAt ?? story.position
        if !follow && start != story.position { returnTo = story.position }
        place = (0...story.paragraphs.count).contains(start) ? start : 0
        top = startAt == nil && place == 0 ? -1 : place
      }
      .task(id: account.owner) {
        guard let sync = story.sync, sync.unit == nil, let owner = account.owner,
          owner == story.accountID
        else { return }
        do {
          let source: PageSource? = try await account.mutate(
            "readingPages:prepareSource",
            [
              "articleId": sync.article, "timeZone": TimeZone.current.identifier,
              "paragraphs": story.paragraphs,
            ])
          guard !Task.isCancelled, story.accountID == owner, story.sync?.article == sync.article
          else { return }
          story.pageSource = source
        } catch { return }
      }
      .task(id: phase) { await measureReading() }
      .onChange(of: phase) { if phase != .active { remember() } }
      .onChange(of: passage?.id) { lastActivity = Date() }
      .onDisappear { remember() }
  }

  var body: some View {
    scrollingPaper
      .onChange(of: player.completed) { _, id in
        if follow && id == story.id { move(to: story.paragraphs.count) }
      }
      .confirmationDialog(
        "Listen from this passage",
        isPresented: Binding(get: { voiceStart != nil }, set: { if !$0 { voiceStart = nil } }),
        titleVisibility: .visible, presenting: voiceStart
      ) { start in
        Button("Account voice") { play(start, online: true) }
        Button("Device voice") { play(start, online: false) }
      } message: { _ in
        Text(
          "Account voice sends the article to your configured providers and uses OpenRouter credit. Device voice works offline."
        )
      }
      .onChange(of: player.followRequest) {
        if player.story?.id == story.id {
          follow = true
          move(to: player.index)
        }
      }
      .onChange(of: player.index) { _, value in
        if follow && player.story?.id == story.id { move(to: value) }
      }
      .task(id: max(0, place) / 3) { await think() }
      .sensoryFeedback(.selection, trigger: story.favorite)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .primaryAction) { readerControls }
      }
      .sheet(item: $passage) { item in
        Margin(
          story: $story, index: item.id,
          draft: Binding(get: { drafts[item.id] ?? Draft() }, set: { drafts[item.id] = $0 }))
      }
      .sheet(isPresented: $summary) {
        Margin(story: $story, index: nil, draft: .constant(Draft()))
      }
      .sheet(isPresented: $chapters) {
        NavigationStack {
          BookChapters(articleID: story.remoteID ?? "", title: story.title) { next in
            chapters = false
            changeChapter(next)
          }.toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Close") { chapters = false } }
          }
        }
      }
      .sheet(isPresented: $style) {
        Form {
          LabeledContent("Type size") {
            Slider(value: $scale, in: 0.8...1.6, step: 0.1).frame(maxWidth: 190)
          }
          Toggle("Serif type", isOn: $serif)
          Toggle("Warm paper", isOn: $warm)
        }.presentationDetents([.height(245)]).presentationDragIndicator(.visible)
      }
  }

  private func landmarkTitle(_ index: Int) -> String {
    let excerpt = String(story.paragraphs[index].prefix(30))
    return "¶ \(index + 1)  \(excerpt)"
  }

  @ViewBuilder private var readerControls: some View {

    Button("Reading style", systemImage: "textformat.size") { style = true }
    Menu {
      Button(
        story.finished ? "Mark unread" : "Done",
        systemImage: story.finished ? "arrow.uturn.backward" : "checkmark", action: finish)
      Button(
        story.favorite ? "Remove from Loved" : "Love this article",
        systemImage: story.favorite ? "heart.fill" : "heart"
      ) {
        story.favorite.toggle()
        library.save()
      }
      if let key = story.remoteID,
        let url = URL(string: "/read/" + key, relativeTo: AccountReader.root)?.absoluteURL
      {
        Button("Open in account", systemImage: "book.pages") { openAccount(url) }
        if key.contains("?unit=") {
          Button("Chapters", systemImage: "list.bullet") { chapters = true }
        }
      }
      Button("Summarize on device", systemImage: "text.alignleft") { summary = true }
      if player.story?.id == story.id && !follow {
        Button("Follow along", systemImage: "headphones") { listen() }
      }
      Button("Listen from this page", systemImage: "headphones") { listen(at: max(0, place)) }
      if let url = story.url {
        ShareLink(item: url)
        Link("Open original", destination: url)
      } else {
        ShareLink(item: story.paragraphs.joined(separator: "\n\n"))
      }
      Section("Go to") {
        if let returnTo {
          Button("Back to my place", systemImage: "arrow.uturn.backward") {
            jump(to: returnTo)
            self.returnTo = nil
          }
        }
        Button("Beginning", systemImage: "arrow.up.to.line") { jump(to: -1) }
        ForEach(landmarks, id: \.self) { index in
          Button(landmarkTitle(index)) {
            jump(to: index)
          }
        }
      }
    } label: {
      Label("Article options", systemImage: "ellipsis")
    }

  }

  var header: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text(story.source).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
      Text(story.title).font(.system(.largeTitle, design: .serif, weight: .bold))
      if let part = story.bookPart { Button(part, systemImage: "list.bullet") { chapters = true } }
      HStack(spacing: 14) {
        Text("\(story.minutes) min read").foregroundStyle(.secondary)
        Button(
          player.story?.id == story.id
            ? "Follow along" : canUseAccountVoice ? "Listen" : "Device voice",
          systemImage: "headphones"
        ) { listen() }.frame(minHeight: 44)
      }.font(.subheadline)
      Divider()
    }
  }

  func paragraph(_ i: Int) -> some View {
    let marked = story.marks.contains(i)
    let speaking = player.story?.id == story.id && player.index == i
    return VStack(alignment: .leading, spacing: 10) {
      let words = story.pageSource?.nativeWords ?? story.pageSource?.paragraphWords
      let count = words?.indices.contains(i) == true ? words?[i] ?? 0 : 0
      Text(story.paragraphs[i])
        .font(.system(size: base * scale, design: serif ? .serif : .default))
        .lineSpacing(base * scale * 0.32)
        .fixedSize(horizontal: false, vertical: true)
        .background(
          (marked || story.sync?.otherMarks.contains(i) == true
            ? Color.yellow.opacity(0.25) : speaking ? Color.secondary.opacity(0.14) : .clear)
            .padding(-5)
        )
        .onGeometryChange(for: Range<Int>.self) { proxy in
          PageClock.visible(
            words: count, rect: proxy.frame(in: .scrollView),
            height: proxy.bounds(of: .scrollView)?.height ?? 0)
        } action: { cells in
          visibleCells[i] = cells.isEmpty ? nil : cells
        }
        .onDisappear { visibleCells[i] = nil }
      if let note = story.notes[i] {
        Text(note).font(.callout).padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(.tint).frame(width: 2) }
          .accessibilityLabel("Your note: \(note)")
      }
      if let notes = story.sync?.otherNotes[i] {
        Text(notes.joined(separator: "\n\n")).font(.callout).padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(.tint).frame(width: 2) }
      }
      if let answers = story.sync?.otherAnswers[i] {
        pencil(answers.joined(separator: "\n\n"), label: "Marginalia’s answer", lines: 5)
      }
      if let kept = story.keptAnswers?[i] {
        pencil(kept, label: "Marginalia's answer", lines: 5)
      }
      if let remark = story.pencil?[i] { pencil(remark, label: "Marginalia", lines: 4) }
    }
    .contentShape(Rectangle())
    .onTapGesture { passage = Passage(id: i) }
    .accessibilityAddTraits(.isButton)
    .accessibilityHint("Add a note, highlight or ask about this passage")
    .contextMenu {
      Button(marked ? "Remove highlight" : "Highlight", systemImage: "highlighter") {
        if marked { story.marks.remove(i) } else { story.marks.insert(i) }
        library.save()
      }
      Button("Listen from here", systemImage: "headphones") { listen(at: i) }
      Button("Copy", systemImage: "doc.on.doc") {
        UIPasteboard.general.string = story.paragraphs[i]
      }
      ShareLink(item: story.paragraphs[i])
    }
  }

  func pencil(_ text: String, label: String, lines: Int) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(label).font(.caption2)
      Text(text).font(.system(.footnote, design: .serif)).lineLimit(lines)
    }
    .foregroundStyle(.secondary).padding(.leading, 16)
    .overlay(alignment: .leading) { Rectangle().fill(.quaternary).frame(width: 1) }
    .accessibilityElement(children: .combine)
  }

  var landmarks: [Int] {
    story.marks.union(story.notes.keys).union((story.keptAnswers ?? [:]).keys)
      .filter { story.paragraphs.indices.contains($0) }.sorted()
  }

  func move(to index: Int) {
    scrolling = false
    top = index
    place = index
    moved = true
  }

  func jump(to index: Int) {
    returnTo = top ?? place
    follow = false
    move(to: index)
    remember()
  }

  var canUseAccountVoice: Bool {
    story.sync != nil && account.owner != nil && story.accountID == account.owner
  }

  func listen(at index: Int? = nil) {
    if player.story?.id == story.id && index == nil {
      follow = true
      player.resume()
      move(to: player.index)
      return
    }
    let target = index ?? (story.audioPosition > 0 ? story.audioPosition : max(0, place))
    if canUseAccountVoice { voiceStart = target } else { play(target, online: false) }
  }

  func play(_ target: Int, online: Bool) {
    follow = true
    player.start(story, at: target, account: online ? account : nil)
    move(to: player.index)
  }

  func remember() {
    if moved && !story.paragraphs.isEmpty {
      story.position = min(max(0, place), story.paragraphs.count - 1)
    }
    library.save()
  }

  func finish() {
    remember()
    moved = false
    scrolling = false
    follow = false
    story.finished.toggle()
    if !story.finished { story.position = 0 }
    library.save()
    dismiss()
  }

  func think() async {
    guard suggestions, Insights.available, (try? await Task.sleep(for: .seconds(1.5))) != nil else {
      return
    }
    let start = place <= 0 ? 0 : place + 1
    let used = considered.union((story.pencil ?? [:]).keys)
    let ahead = (start..<start + 6).filter { index in
      story.paragraphs.indices.contains(index) && story.paragraphs[index].count >= 120
        && !used.contains { abs($0 - index) < 3 }
    }
    guard let index = ahead.max(by: { story.paragraphs[$0].count < story.paragraphs[$1].count })
    else { return }
    considered.insert(index)
    do {
      let remark = try await Insights.consider(
        story.paragraphs, at: index, notes: ownNotes(except: index))
      guard let remark, story.pencil?[index] == nil else { return }
      var pencil = story.pencil ?? [:]
      pencil[index] = remark
      story.pencil = pencil
      library.save()
    } catch {
      if Task.isCancelled { considered.remove(index) }
    }
  }

  func ownNotes(except index: Int) -> [OwnNote] {
    library.stories.flatMap { item in
      var own = item.notes.filter { item.id != story.id || $0.key != index }.sorted {
        $0.key < $1.key
      }.map { OwnNote(label: "your note on “\(item.title)” ¶\($0.key + 1)", text: $0.value) }
      if let reflection = item.reflection {
        own.append(OwnNote(label: "your reflection on “\(item.title)”", text: reflection))
      }
      return own
    }
  }
}

struct Margin: View {
  @Binding var story: Story
  let index: Int?
  @Binding var draft: Draft
  @Environment(Library.self) var library
  @Environment(\.dismiss) var dismiss
  @State private var working = false
  @State private var failure = ""
  @State private var job: Task<Void, Never>?

  var body: some View {
    NavigationStack {
      Form {
        if let index {
          Section {
            Text(story.paragraphs[index]).font(.system(.body, design: .serif)).textSelection(
              .enabled)
            Toggle(
              "Highlight",
              isOn: Binding(
                get: { story.marks.contains(index) },
                set: { value in
                  if value { story.marks.insert(index) } else { story.marks.remove(index) }
                  library.save()
                }))
            TextField(
              "Write a margin note",
              text: Binding(
                get: { story.notes[index] ?? "" },
                set: {
                  story.notes[index] = $0.isEmpty ? nil : $0
                }), axis: .vertical
            ).lineLimit(3...10)
          }
          if let notes = story.sync?.otherNotes[index] {
            Section("Your account notes") {
              Text(notes.joined(separator: "\n\n")).textSelection(.enabled)
            }
          }
          if let answers = story.sync?.otherAnswers[index] {
            Section("Kept from Marginalia") {
              Text(answers.joined(separator: "\n\n")).textSelection(.enabled)
            }
          }
          if let remark = story.pencil?[index] {
            Section("Marginalia noticed") {
              Text(remark).foregroundStyle(.secondary).textSelection(.enabled)
              if story.keptAnswers?[index]?.contains(remark) != true {
                Button("Keep") { keep(remark) }
              }
            }
          }
          if let kept = story.keptAnswers?[index] {
            Section("Kept from Marginalia") {
              Text(kept).foregroundStyle(.secondary).textSelection(.enabled)
              Button("Remove", role: .destructive) {
                story.keptAnswers?[index] = nil
                library.save()
              }
            }
          }
        }
        Section("On this device") {
          if Insights.available {
            if index != nil {
              TextField("Ask about this passage", text: $draft.question, axis: .vertical)
            }
            Button(
              index == nil
                ? "Summarize article" : draft.question.isEmpty ? "Explain passage" : "Ask"
            ) { generate() }
            .disabled(working)
            if working { ProgressView("Reading…") }
          } else {
            Text(
              "For summaries and explanations, turn on Apple Intelligence on a supported device and wait for the model to download."
            )
          }
          if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
          let result = index == nil ? story.summary : draft.answer
          if !result.isEmpty {
            Text(result).textSelection(.enabled)
            if index != nil {
              Button("Keep") {
                keep([draft.asked, result].filter { !$0.isEmpty }.joined(separator: "\n"))
                draft = Draft()
              }
            }
          }
        }
      }
      .navigationTitle(index == nil ? "Summary" : "In the margin")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
    }
    .modifier(Autosave(value: story.notes))
    .onDisappear { job?.cancel() }
  }

  func keep(_ text: String) {
    guard let index else { return }
    var kept = story.keptAnswers ?? [:]
    kept[index] = [kept[index], text].compactMap { $0 }.joined(separator: "\n\n")
    story.keptAnswers = kept
    library.save()
  }

  func generate() {
    working = true
    failure = ""
    job = Task {
      defer { working = false }
      do {
        if let index {
          let asked = draft.question
          let answer = try await Insights.answer(
            asked.isEmpty ? "Explain the selected passage in plain language." : asked,
            text: Insights.passage(story.paragraphs, at: index))
          draft.asked = asked
          draft.answer = answer
        } else {
          story.summary = try await Insights.summarize(story.paragraphs)
          library.save()
        }
      } catch is CancellationError {
      } catch { failure = error.localizedDescription }
    }
  }
}
