import SwiftUI

struct Passage: Identifiable {
  let id: Int
  var selected: NSRange?
}

struct Reader: View {
  @Binding var story: Story
  var startAt: Int? = nil
  var focusing: Notebook.Place? = nil
  var changeChapter: (Story) -> Void
  var visit: (URL) -> Void = { _ in }
  var turn: (String, Int?) -> Void = { _, _ in }
  @Environment(\.scenePhase) var phase
  @State var visibleCells = [Int: Range<Int>]()
  var readingText: Bool {
    !scrolling && panels.current == nil
  }
  @State var lastActivity = Date()
  @Environment(AccountReader.self) private var account
  @AppStorage("marginSuggestions") private var suggestions = true
  @State private var voiceStart: Int?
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
  @State private var panels = ReaderPanels()
  @State private var conversations = Conversations()
  @State private var alongside = Alongside()
  @State private var summaryOpen = false
  @State private var follow = false
  @State private var returnTo: Int?
  @State private var place = 0
  @State private var moved = false
  @State private var scrolling = false
  @State private var placed = false
  @State private var questions = [Int: String]()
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
        BookFoot(story: story, contents: { panels.show(.chapters) }, open: changeChapter)
      }
      .scrollTargetLayout().frame(maxWidth: type.choice.width).padding(
        .horizontal, type.choice.width == 520 ? 35 : type.choice.width == 800 ? 14 : 23
      ).padding(.vertical, 16)
    }
    .background(DeskColor.page).tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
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
      .onChange(of: panels.current?.id) { lastActivity = Date() }
      .task(id: account.owner) {
        guard account.canAnswer(story), story.sync != nil else { return }
        await account.enrich(story.id)
        await alongside.open(story, account: account)
      }
      .task(id: max(0, place)) {
        guard (try? await Task.sleep(for: .seconds(2))) != nil else { return }
        let here = story
        let index = place
        Task { await alongside.reached(index, in: here, account: account) }
      }
      .onDisappear {
        conversations.stopAll()
        story.tidyThreads()
        remember()
      }
  }

  var body: some View {
    playback
      .task(
        id: EditionKey(
          story: story.id, other: edition.comparing, study: edition.studyText,
          retry: edition.problem == nil, owner: account.owner, active: phase != .background)
      ) {
        guard story.scripture != nil, phase != .background, edition.problem == nil else { return }
        await edition.show(story, with: account)
      }
      .onDisappear { edition.clear() }
      .onChange(of: phase) { if phase == .background { edition.clear() } }
      .onKeyPress(.return) {
        let i = currentLine ?? max(0, place)
        guard story.paragraphs.indices.contains(i), readingText else { return .ignored }
        panels.show(.passage(Passage(id: i)))
        return .handled
      }
      .task { arrive() }
      .sheet(item: $panels.current, onDismiss: panels.closed) { panel in
        sheet(panel).onAppear(perform: panels.appeared)
      }
  }

  @ViewBuilder private func sheet(_ panel: ReaderPanel) -> some View {
    switch panel {
    case .map: ArticleMap(story: story, position: max(0, place), jump: jump)
    case .style: ReaderStyle()
    case .chapters:
      NavigationStack {
        BookChapters(articleID: story.remoteID ?? "", title: story.title) { next in
          panels.current = nil
          changeChapter(next)
        }.toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close") { panels.current = nil }
          }
        }
      }
    case .ask:
      ArticleAsk(
        story: $story, conversations: conversations, question: question(-1), jump: jump,
        visit: follow)
    case .notes:
      ArticleNotes(story: $story, jump: jump) { thread in
        panels.show(thread.paragraph.map { .passage(Passage(id: $0)) } ?? .ask)
      }
    case .unsubscribe:
      if let feed = story.feed, let owner = account.owner {
        FeedRemoval(
          feed: FeedSubscription(feed), model: FeedSubscriptions(account: account, owner: owner)
        ) {
          story.feed = StoryFeed(_id: feed._id, title: feed.title, isActive: false)
          library.save()
        }
      }
    case .passage(let passage) where !story.paragraphs.indices.contains(passage.id): EmptyView()
    case .passage(let passage):
      Margin(
        story: $story, index: passage.id, selected: passage.selected,
        conversations: conversations, question: question(passage.id), jump: jump, visit: follow,
        study: story.scripture != nil && story.sync != nil && account.canAnswer(story)
          ? { panels.show(.word(passage)) } : nil)
    case .define(let passage):
      PassageDefinition(
        story: story, paragraph: passage.id,
        selection: chosen(passage) ?? "", offset: passage.selected?.location
      ) { settle($0) }
    case .study: DeepStudy(story: story, jump: jump)
    case .word(let passage):
      WordStudy(story: story, paragraph: passage.id, word: chosen(passage))
    case .remark(let remark):
      AnnotationSheet(story: $story, remark: remark, jump: jump, visit: follow)
    case .note(let draft): NoteEditor(story: $story, draft: draft)
    case .link(let link): LinkSheet(link: link, open: visit)
    case .summaryWord(let argument):
      SummaryWord(argument: argument) { panels.show(.summaryMeaning($0)) }
    case .summaryMeaning(let word):
      SummaryMeaning(story: $story, word: word, conversations: conversations, visit: follow)
    }
  }

  private func chosen(_ passage: Passage) -> String? {
    passage.selected.map { (story.paragraphs[passage.id] as NSString).substring(with: $0) }
  }

  private func question(_ index: Int) -> Binding<String> {
    Binding(get: { questions[index] ?? "" }, set: { questions[index] = $0.isEmpty ? nil : $0 })
  }

  private func settle(_ thread: AnswerThread) {
    story.put(thread)
    library.save()
  }

  private func follow(_ url: URL) {
    if account.owner != nil, DeskRoute(url) == nil, url.isArticle {
      panels.show(.link(LeavingLink(url: url)))
    } else {
      visit(url)
    }
  }

  private func arrive() {
    if let note = focusing?.note, let row = story.sync?.noteRows?.first(where: { $0._id == note }) {
      panels.show(.note(NoteDraft(note: row)))
    } else if let answer = focusing?.answer,
      let thread = story.threads?.first(where: { $0.remoteID == answer })
    {
      panels.show(thread.paragraph.map { .passage(Passage(id: $0)) } ?? .ask)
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
      .onChange(of: story.favorite) { Feedback.shared.tap() }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .primaryAction) { readerControls }
      }
  }

  private func landmarkTitle(_ index: Int) -> String {
    let excerpt = String(story.paragraphs[index].prefix(30))
    return "¶ \(index + 1)  \(excerpt)"
  }

  @ViewBuilder private var readerControls: some View {
    Button("Reading style", systemImage: "textformat.size") { panels.show(.style) }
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
      Button("Find in article", systemImage: "magnifyingglass") { panels.show(.map) }
        .keyboardShortcut("f")
      if story.remoteID?.contains("?unit=") == true {
        Button("Chapters", systemImage: "list.bullet") { panels.show(.chapters) }
      }
      Button("Ask about this article", systemImage: "text.bubble") { panels.show(.ask) }
      Button("Notes", systemImage: "note.text") { panels.show(.notes) }
      Button("Rate this article", systemImage: "star") { jump(to: story.paragraphs.count) }
      if let sync = story.sync, sync.unit == nil, account.owner == story.accountID {
        Button("Write new margin notes", systemImage: "arrow.counterclockwise") {
          let here = story
          Task { await alongside.rewrite(here, account: account) }
        }.disabled(alongside.writing)
      }
      if player.story?.id == story.id && !follow {
        Button("Follow along", systemImage: "headphones") { listen() }
      }
      Button("Listen from this page", systemImage: "headphones") { listen(at: max(0, place)) }
      if let sync = story.sync {
        Button("Copy link", systemImage: "link") {
          UIPasteboard.general.url = AccountCopy.address(sync.article)
        }
      }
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
        Button("Article map", systemImage: "list.number") { panels.show(.map) }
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
      if let part = story.bookPart {
        Button(part, systemImage: "list.bullet") { panels.show(.chapters) }
      }
      HStack(spacing: 14) {
        Text(timeLeft).foregroundStyle(DeskColor.muted)
        Button(
          player.story?.id == story.id
            ? "Follow along" : canUseAccountVoice ? "Listen" : "Device voice",
          systemImage: "headphones"
        ) { listen() }.frame(minHeight: 44)
      }.font(.subheadline)
      if story.scripture?.displayVersionId != nil {
        Text("Listening reads the World English Bible.").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
      ArticleHead(
        story: story, panels: panels, alongside: alongside, visit: visit,
        rate: { jump(to: story.paragraphs.count) })
      PagesToday(revision: max(0, place) / 5)
      if story.scripture != nil {
        EditionBar(story: story, display: edition, turn: turn)
        if account.canAnswer(story), story.sync != nil {
          HStack(spacing: 18) {
            Button("Study this passage") { panels.show(.study) }
            Button("Word study") { panels.show(.word(Passage(id: max(0, currentLine ?? place)))) }
          }.buttonStyle(DeskLink())
          PausedNotes(story: story)
        }
      }
      ArgumentPanel(story: $story, open: $summaryOpen, jump: jump) {
        if let argument = story.argument { panels.show(.summaryWord(argument)) }
      }
      Divider()
    }
  }

  private var timeLeft: String {
    let place = max(0, place)
    guard place > 0, place < story.paragraphs.count else { return "\(story.minutes) min read" }
    return "About \(story.minutes(from: place)) min left"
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
        panels.show(.passage(Passage(id: $0)))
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
      if numbers {
        Text("¶ \(i+1)").font(.caption.monospacedDigit()).foregroundStyle(DeskColor.muted)
      }
      PassageLine(
        story: story, index: i, size: base * type.choice.scale, opening: i == firstLine,
        verse: edition.verses[i], speaking: speaking,
        remarks: margins ? story.remarks(at: i) : [],
        openMargin: { panels.show(.passage(Passage(id: i))) },
        mark: { range, kind, color in
          story.mark(i, range: range, kind: kind, color: color)
          library.save()
        }, define: { panels.show(.define(Passage(id: i, selected: $0))) },
        ask: { panels.show(.passage(Passage(id: i, selected: $0))) }, visit: follow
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
        BesideText(story: story, index: i, conversations: conversations, panels: panels)
      }
    }
    .contentShape(Rectangle())
    .onTapGesture { panels.show(.passage(Passage(id: i))) }
    .accessibilityAddTraits(.isButton)
    .accessibilityHint("Add a note, highlight or ask about this passage")
    .accessibilityAction(named: "Define") { panels.show(.define(Passage(id: i))) }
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

  var landmarks: [Int] {
    story.landmarks
      .filter { story.paragraphs.indices.contains($0) }.sorted()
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
