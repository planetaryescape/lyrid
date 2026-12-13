import SwiftUI

struct Passage: Identifiable {
  let id: Int
  var selected: NSRange?
}

struct Draft: Hashable {
  var history: [[String: String]] = []
  var question = ""
  var asked = ""
  var answer = ""
}

struct Reader: View {
  @Binding var story: Story
  var startAt: Int? = nil
  var changeChapter: (Story) -> Void
  var visit: (URL) -> Void = { _ in }
  var turn: (String, Int?) -> Void = { _, _ in }
  @Environment(\.scenePhase) var phase
  @State var visibleCells = [Int: Range<Int>]()
  var readingText: Bool {
    !scrolling && !showMap && definition == nil && !summary && !style && !chapters && passage == nil
  }
  @State var lastActivity = Date()
  @Environment(AccountReader.self) private var account
  @AppStorage("marginSuggestions") private var suggestions = true
  @State private var voiceStart: Int?
  @State private var chapters = false
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @Environment(\.dismiss) var dismiss
  @State private var type = ReadingType.shared
  @State private var edition = EditionDisplay()
  @ScaledMetric private var base = 20.0
  @State private var top: Int?
  @AppStorage("paragraphNumbers") private var numbers = false
  @AppStorage("readerFocus") private var focus = false
  @AppStorage("readerMargins") private var margins = true
  @State private var currentLine: Int?
  @State private var showMap = false
  @State private var definition: Passage?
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
  @State private var cloudThoughts = 0
  @State private var closing: Closing?

  private var paper: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: gap) {
        header.id(-1)
        ForEach(rows, id: \.first) { row in
          let index = row[0]
          line(row).id(index)
            .onGeometryChange(for: Bool.self) { proxy in
              guard let height = proxy.bounds(of: .scrollView)?.height else { return false }
              let rect = proxy.frame(in: .scrollView)
              return rect.minY <= height * 0.4 && rect.maxY + 22 > height * 0.4
            } action: { active in
              if active { currentLine = index }
            }
            .opacity(
              focus && (currentLine ?? max(0, place)) != index && !(follow && player.index == index)
                ? 0.46 : 1)
        }
        if let scripture = story.scripture {
          EditionCredit(scripture: scripture, display: edition)
        }
        Reflection(story: $story, closing: $closing, finish: finish)
          .id(story.paragraphs.count)
      }
      .scrollTargetLayout().frame(maxWidth: type.choice.width).padding(
        .horizontal, type.choice.width == 520 ? 35 : type.choice.width == 800 ? 14 : 23
      ).padding(.vertical, 16)
    }
    .background(DeskColor.page).tint(DeskColor.ink)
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
    playback
      .task(id: EditionKey(story: story.id, other: edition.comparing, study: edition.studyText, retry: edition.problem == nil, owner: account.owner, active: phase != .background)) {
        guard story.scripture != nil, phase != .background, edition.problem == nil else { return }
        await edition.show(story, with: account)
      }
      .onDisappear { edition.clear() }
      .onKeyPress(.return) {
        let i = currentLine ?? max(0, place)
        guard story.paragraphs.indices.contains(i), readingText else { return .ignored }
        passage = Passage(id: i)
        return .handled
      }
      .sheet(isPresented: $showMap) {
        ArticleMap(story: story, position: max(0, place), jump: jump)
      }
      .sheet(item: $definition) { item in
        PassageDefinition(
          story: story, paragraph: item.id,
          selection: item.selected.map {
            (story.paragraphs[item.id] as NSString).substring(with: $0)
          } ?? "", offset: item.selected?.location,
          answered: { word, answer in
            drafts[item.id, default: Draft()].asked = word
            drafts[item.id, default: Draft()].answer = answer
          },
          keep: {
            keep($0, at: item.id)
            drafts[item.id] = nil
          })
      }
  }

  private var playback: some View {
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
          story: $story, index: item.id, selected: item.selected,
          draft: Binding(get: { drafts[item.id] ?? Draft() }, set: { drafts[item.id] = $0 }))
      }
      .sheet(isPresented: $summary) {
        Margin(
          story: $story, index: nil,
          draft: Binding(get: { drafts[-1] ?? Draft() }, set: { drafts[-1] = $0 }))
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
        PaperForm {
          TypePanel()
          Section("Page") {
            Toggle("Focus on the current paragraph", isOn: $focus)
            Toggle("Paragraph numbers", isOn: $numbers)
            Toggle("Show the margins", isOn: $margins)
          }
        }.tint(DeskColor.ink)
          .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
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
      Button(
        story.saved == true ? "Remove from Saved" : "Save for later",
        systemImage: story.saved == true ? "bookmark.fill" : "bookmark"
      ) {
        story.saved = !(story.saved ?? false)
        library.save()
      }
      Button("Find in article", systemImage: "magnifyingglass") { showMap = true }.keyboardShortcut(
        "f")
      if story.remoteID?.contains("?unit=") == true {
        Button("Chapters", systemImage: "list.bullet") { chapters = true }
      }
      Button("Summary and questions", systemImage: "text.alignleft") { summary = true }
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
        Button("Article map", systemImage: "list.number") { showMap = true }
        Button("Reflection", systemImage: "square.and.pencil") { jump(to: story.paragraphs.count) }
        ForEach(landmarks.prefix(5), id: \.self) { index in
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
      Text(story.source).font(.subheadline.weight(.semibold)).foregroundStyle(DeskColor.muted)
      Text(story.title).font(.system(.largeTitle, design: .serif, weight: .bold))
      if let part = story.bookPart { Button(part, systemImage: "list.bullet") { chapters = true } }
      HStack(spacing: 14) {
        Text("\(story.minutes) min read").foregroundStyle(DeskColor.muted)
        Button(
          player.story?.id == story.id
            ? "Follow along" : canUseAccountVoice ? "Listen" : "Device voice",
          systemImage: "headphones"
        ) { listen() }.frame(minHeight: 44)
      }.font(.subheadline)
      if story.scripture != nil { EditionBar(story: story, display: edition, turn: turn) }
      Divider()
    }
  }

  var gap: CGFloat { type.choice.indented ? 8 : 22 }

  var firstLine: Int? {
    story.paragraphs.indices.first {
      (story.looks?[$0]?.block ?? .body) == .body && story.paragraphs[$0].count > 60
    }
  }

  var rows: [[Int]] { LineLook.rows(story.looks, count: story.paragraphs.count) }

  @ViewBuilder private func line(_ row: [Int]) -> some View {
    if row.count == 1 {
      paragraph(row[0])
    } else {
      TableRow(story: story, cells: row, size: base * type.choice.scale) {
        passage = Passage(id: $0)
      }
    }
  }

  func paragraph(_ i: Int) -> some View {
    let marked = story.marks.contains(i)
    let speaking = player.story?.id == story.id && player.index == i
    return VStack(alignment: .leading, spacing: 10) {
      let words = story.pageSource?.nativeWords ?? story.pageSource?.paragraphWords
      let count = words?.indices.contains(i) == true ? words?[i] ?? 0 : 0
      if let pages = story.pdfPages, pages.indices.contains(i), i == 0 || pages[i - 1] != pages[i] {
        Text("Page \(pages[i])").font(.caption).foregroundStyle(DeskColor.muted)
      }
      if numbers { Text("¶ \(i+1)").font(.caption.monospacedDigit()).foregroundStyle(DeskColor.muted) }
      PassageLine(
        story: story, index: i, size: base * type.choice.scale, opening: i == firstLine,
        verse: edition.verses[i], speaking: speaking,
        openMargin: { passage = Passage(id: i) },
        mark: { range, kind, color in
          story.mark(i, range: range, kind: kind, color: color)
          library.save()
        }, define: { definition = Passage(id: i, selected: $0) },
        ask: { passage = Passage(id: i, selected: $0) }, visit: visit
      )
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: Range<Int>.self) { proxy in
        PageClock.visible(
          words: count, rect: proxy.frame(in: .scrollView),
          height: proxy.bounds(of: .scrollView)?.height ?? 0)
      } action: { cells in
        visibleCells[i] = cells.isEmpty ? nil : cells
      }
      .onDisappear { visibleCells[i] = nil }
      if let verse = edition.beside[i] {
        VStack(alignment: .leading, spacing: 4) {
          Text(verse.text).font(Font(type.choice.face.font(base * type.choice.scale * 0.86)))
            .lineSpacing(5).foregroundStyle(DeskColor.soft)
          Text(edition.other?.abbreviation ?? "").font(.caption2).foregroundStyle(DeskColor.muted)
        }
        .padding(.leading, 16)
        .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 1) }
      }
      if margins {
        if let note = story.notes[i] {
          Text(note).font(.callout).padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(DeskColor.pencil).frame(width: 2) }
            .accessibilityLabel("Your note: \(note)")
        }
        if let notes = story.sync?.otherNotes[i] {
          Text(notes.joined(separator: "\n\n")).font(.callout).padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(DeskColor.pencil).frame(width: 2) }
        }
        if let answers = story.sync?.otherAnswers[i] {
          pencil(answers.joined(separator: "\n\n"), label: "Marginalia’s answer", lines: 5)
        }
        if let kept = story.keptAnswers?[i] {
          pencil(kept, label: "Marginalia's answer", lines: 5)
        }
        if let remark = story.pencil?[i] { pencil(remark, label: "Marginalia", lines: 4) }
      }
    }
    .contentShape(Rectangle())
    .onTapGesture { passage = Passage(id: i) }
    .accessibilityAddTraits(.isButton)
    .accessibilityHint("Add a note, highlight or ask about this passage")
    .accessibilityAction(named: "Define") { definition = Passage(id: i) }
    .accessibilityActions {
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
    .foregroundStyle(DeskColor.muted).padding(.leading, 16)
    .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 1) }
    .accessibilityElement(children: .combine)
  }

  var landmarks: [Int] {
    story.markedParagraphs.union(story.notes.keys).union((story.keptAnswers ?? [:]).keys)
      .filter { story.paragraphs.indices.contains($0) }.sorted()
  }

  func keep(_ text: String, at i: Int) {
    if story.keptAnswers == nil { story.keptAnswers = [:] }
    story.keptAnswers?[i] = [story.keptAnswers?[i], text].compactMap { $0 }.joined(
      separator: "\n\n")
    library.save()
  }

  func move(to index: Int) {
    scrolling = false
    top = index
    place = index
    moved = true
  }

  func jump(to index: Int) {
    if returnTo == nil { returnTo = top ?? place }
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
    guard margins, suggestions, Insights.available || account.canAnswer(story),
      (try? await Task.sleep(for: .seconds(1.5))) != nil
    else {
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
    let lines = story.paragraphs
    let notes = Insights.related(to: lines[index], in: ownNotes(except: index))
    let request = MarginThoughts.remarkRequest(
      lines, at: index, title: story.title, notes: notes)
    let cloud: (() async throws -> String?)? =
      account.canAnswer(story) && cloudThoughts < MarginThoughts.cloudLimit
      ? {
        cloudThoughts += 1
        return try MarginThoughts.remark(try await account.companion(request), notes: notes)
      } : nil
    let device: (() async throws -> String?)? =
      Insights.available
      ? { try await Insights.consider(lines, at: index, notes: notes) } : nil
    do {
      let remark = try await Companion.first(cloud: cloud, device: device).value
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

private struct EditionKey: Hashable {
  let story: UUID
  let other: Int?
  let study: Bool
  let retry: Bool
  let owner: String?
  let active: Bool
}
