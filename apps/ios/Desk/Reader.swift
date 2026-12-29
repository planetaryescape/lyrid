import QuartzCore
import SwiftUI

struct Passage: Identifiable {
  let id: Int
  var selected: NSRange?
  var reach: PassageSpan?
  var answer: String?
  var asking: AnswerThread.Mode?
  var followUp = false

  func selection(in story: Story) -> String? {
    guard story.paragraphs.indices.contains(id) else { return nil }
    let line = story.paragraphs[id]
    guard let selected else { return line }
    guard selected.location >= 0, selected.location <= line.utf16.count,
      selected.length > 0, selected.length <= line.utf16.count - selected.location,
      let range = Range(selected, in: line)
    else { return nil }
    return String(line[range])
  }
}

@MainActor @Observable final class ReaderScrollState {
  enum Command: Equatable {
    case id(Int)
    case y(CGFloat, animated: Bool)
  }

  var place = 0
  var settledPlace = 0
  var lineAtFocus: Int?
  var titleGone = false
  var onScreen = Set<Int>()
  var scrolling = false {
    didSet {
      isScrolling = scrolling
      if !scrolling { applyPendingCells() }
    }
  }
  @ObservationIgnored var isScrolling = false
  @ObservationIgnored var animating = false
  @ObservationIgnored var programmaticUntil: CFTimeInterval = 0
  var moved = false
  var trail = [Int]()
  var commandNonce = 0
  @ObservationIgnored var pendingCommand: Command?
  @ObservationIgnored var visibleCells = [Int: Range<Int>]()
  @ObservationIgnored private var pendingCells = [Int: Range<Int>?]()
  @ObservationIgnored var lastActivity = Date()
  @ObservationIgnored var sampler = ScrollFrameSampler()
  @ObservationIgnored private var idleSaveTask: Task<Void, Never>?

  func setVisibleCells(_ cells: Range<Int>, at index: Int) {
    let next = cells.isEmpty ? nil : cells
    if isScrolling {
      pendingCells.updateValue(next, forKey: index)
    } else if visibleCells[index] != next {
      ReaderDiagnostics.shared.recordVisibleCellsUpdate()
      visibleCells[index] = next
    }
  }

  func forgetVisibleCells(at index: Int) {
    pendingCells.removeValue(forKey: index)
    visibleCells[index] = nil
  }

  private func applyPendingCells() {
    guard !pendingCells.isEmpty else { return }
    for (index, cells) in pendingCells where visibleCells[index] != cells {
      ReaderDiagnostics.shared.recordVisibleCellsUpdate()
      visibleCells[index] = cells
    }
    pendingCells.removeAll()
  }

  @discardableResult func endScrolling() -> Bool {
    guard scrolling else { return false }
    scrolling = false
    let sampled = sampler.stop()
    ReaderDiagnostics.shared.endScrollSession(
      frames: sampled.frames, hitchedFrames: sampled.hitchedFrames,
      hitchMs: sampled.hitchMs, worstFrameMs: sampled.worstFrameMs)
    return true
  }

  func cancelIdleSave() {
    idleSaveTask?.cancel()
    idleSaveTask = nil
  }

  func scheduleIdleSave(delay: Duration = .milliseconds(1200), action: @escaping @MainActor () -> Void) {
    idleSaveTask?.cancel()
    idleSaveTask = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: delay) } catch { return }
      guard !Task.isCancelled, let self, !self.scrolling, !self.animating else { return }
      self.idleSaveTask = nil
      action()
    }
  }

  func scrollTo(id: Int) {
    programmaticUntil = CACurrentMediaTime() + 0.4
    pendingCommand = .id(id)
    commandNonce &+= 1
  }

  func scrollTo(y: CGFloat, animated: Bool) {
    programmaticUntil = CACurrentMediaTime() + 0.4
    pendingCommand = .y(y, animated: animated)
    commandNonce &+= 1
  }

  func currentLine(follow: Bool) -> Int? {
    moved || scrolling || follow ? lineAtFocus : nil
  }

  var inView: ClosedRange<Int>? {
    guard let first = onScreen.min(), let last = onScreen.max() else { return nil }
    return first...last
  }
}

struct StoryIndex: Equatable {
  let paragraphCount: Int
  let totalBytes: Int
  let prefixBytes: [Int]
  let prefixWords: [Int]
  let totalWords: Int
  let firstLine: Int?
  let rows: [[Int]]

  init() {
    paragraphCount = 0
    totalBytes = 0
    prefixBytes = [0]
    prefixWords = [0]
    totalWords = 0
    firstLine = nil
    rows = []
  }

  init(story: Story) {
    let paragraphs = story.paragraphs
    let count = paragraphs.count
    paragraphCount = count
    var bytes = [Int]()
    bytes.reserveCapacity(count + 1)
    bytes.append(0)
    var words = [Int]()
    words.reserveCapacity(count + 1)
    words.append(0)
    var b = 0
    var w = 0
    var first: Int?
    for i in 0..<count {
      let p = paragraphs[i]
      b += p.utf8.count
      bytes.append(b)
      w += Story.words(p)
      words.append(w)
      if first == nil, (story.looks?[i]?.block ?? .body) == .body, p.count > 60 {
        first = i
      }
    }
    totalBytes = b
    prefixBytes = bytes
    totalWords = w
    prefixWords = words
    firstLine = first
    rows = LineLook.rows(story.looks, count: count)
  }

  func share(before index: Int) -> Double {
    guard totalBytes > 0 else { return 0 }
    let clamped = min(max(0, index), paragraphCount)
    return Double(prefixBytes[clamped]) / Double(totalBytes)
  }

  func minutes(from index: Int) -> Int {
    let clamped = min(max(0, index), paragraphCount)
    let remaining = max(0, totalWords - prefixWords[clamped])
    return max(1, (remaining + 209) / 210)
  }
}

@MainActor final class StoryIndexCache {
  private var storyID: UUID?
  private var paragraphCount = -1
  private var looksCount = -1
  private var firstParagraph: String?
  private var lastParagraph: String?
  private var cached = StoryIndex()

  func index(for story: Story) -> StoryIndex {
    let looksCount = story.looks?.count ?? 0
    if storyID == story.id, paragraphCount == story.paragraphs.count,
      self.looksCount == looksCount,
      firstParagraph == story.paragraphs.first, lastParagraph == story.paragraphs.last
    {
      return cached
    }
    let next = StoryIndex(story: story)
    storyID = story.id
    paragraphCount = story.paragraphs.count
    self.looksCount = looksCount
    firstParagraph = story.paragraphs.first
    lastParagraph = story.paragraphs.last
    cached = next
    return next
  }
}

struct Reader: View {
  let original: Story
  var startAt: Int? = nil
  var focusing: Notebook.Place? = nil
  var changeChapter: (Story) -> Void
  var visit: (URL) -> Void = { _ in }
  var turn: (String, Int?) -> Void = { _, _ in }
  var onPositionSaved: (Int) -> Void = { _ in }
  var story: Story {
    get { library.stories.first { $0.id == original.id } ?? original }
    nonmutating set {
      if let index = library.stories.firstIndex(where: { $0.id == newValue.id }) {
        library.stories[index] = newValue
      }
    }
  }
  private var storyBinding: Binding<Story> {
    Binding(
      get: { library.stories.first { $0.id == original.id } ?? original },
      set: { value in
        if let index = library.stories.firstIndex(where: { $0.id == value.id }) {
          library.stories[index] = value
        }
      })
  }
  @Environment(\.scenePhase) var phase
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.horizontalSizeClass) private var breadth
  @State private var width = 0.0
  @State private var cursor: Int?
  @State private var stepped: String?
  @State var scroll = ReaderScrollState()
  @State private var indexCache = StoryIndexCache()
  @State private var look = DeskLook.shared
  var visibleCells: [Int: Range<Int>] {
    get { scroll.visibleCells }
    nonmutating set { scroll.visibleCells = newValue }
  }
  var readingText: Bool {
    !scroll.scrolling && panels.current == nil
  }
  var lastActivity: Date {
    get { scroll.lastActivity }
    nonmutating set { scroll.lastActivity = newValue }
  }
  @Environment(AccountReader.self) var account
  @AppStorage("marginSuggestions") private var suggestions = true
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false

  struct ReadingAhead: Equatable {
    let story: UUID
    let owner: String?
    let enabled: Bool
    let online: Bool
    let plan: String?
    let local: Bool
    let place: Int
  }

  func readingAhead(_ index: Int) -> ReadingAhead {
    ReadingAhead(
      story: story.id, owner: account.owner, enabled: margins && suggestions && phase == .active,
      online: !deviceOnly, plan: account.plan.preparing ? account.plan.active?.id : nil,
      local: OfflineModels.shared.available, place: max(0, index))
  }
  @State private var voiceStart: Int?
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @Environment(\.dismiss) var dismiss
  @State private var type = ReadingType.shared
  @State private var edition = EditionDisplay()
  @ScaledMetric private var base = 20.0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AppStorage("paragraphNumbers") private var numbers = false
  @AppStorage("readerFocus") private var focus = false
  @AppStorage("readerMargins") private var margins = true
  private var currentLine: Int? { scroll.currentLine(follow: follow) }
  @State private var panels = ReaderPanels()
  @State private var conversations = Conversations()
  @State private var alongside = Alongside()
  @State private var summaryOpen = false
  @State private var follow = false
  @AccessibilityFocusState private var spoken: Int?
  @State private var placed = false
  @State private var questions = [Int: String]()
  @State private var considered = Set<Int>()
  @State private var cloudThoughts = 0
  @State private var closing: Closing?
  @State private var held: PassageInk?
  @State private var tooLong = false
  @State private var rewriting = false
  @State private var notesOpen = false
  @State private var noteEditorOpen = false
  @State private var notesHeight = PresentationDetent.medium

  private var spread: PageSpread {
    PageSpread(
      width: width, choice: type.choice.width, beside: margins,
      regular: breadth == .regular && !size.isAccessibilitySize)
  }

  private var paper: some View {
    let spread = spread
    let index = indexCache.index(for: story)
    return ScrollView {
      LazyVStack(alignment: .leading, spacing: gap) {
        across(header(index), spread).id(-1)
        ForEach(index.rows, id: \.[0]) { row in
          let rowIndex = row[0]
          across(beside(row, spread, firstLine: index.firstLine), spread, whole: true)
            .modifier(
              LineAtFocusTracker(
                enabled: focus || spread.map, index: rowIndex, scroll: scroll))
            .modifier(
              FocusRowDim(
                enabled: focus, row: row, scroll: scroll, follow: follow,
                playingRow: follow && row.contains(player.index), story: story))
        }
        if let scripture = story.scripture {
          across(EditionCredit(scripture: scripture, display: edition), spread)
        }
        across(Reflection(story: storyBinding, closing: $closing, finish: finish), spread)
          .id(story.paragraphs.count)
        across(
          BookFoot(story: story, contents: { panels.show(.chapters) }, open: changeChapter), spread)
      }
      .scrollTargetLayout().padding(.vertical, 16).coordinateSpace(name: "paper")
    }
    .onGeometryChange(for: Double.self) {
      $0.size.width
    } action: {
      if width != $0 { width = $0 }
    }
    .background(DeskColor.page).tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
    .modifier(
      ReaderScrollPositionModifier(scroll: scroll) { value in
        let externalTop =
          value == -1 && !follow && scroll.place > 0
          && CACurrentMediaTime() > scroll.programmaticUntil
        guard scroll.scrolling || scroll.animating || externalTop, let value else { return }
        ReaderDiagnostics.shared.recordTopPositionUpdate()
        scroll.lastActivity = Date()
        scroll.place = max(0, value)
        if cursor != nil { cursor = nil }
        scroll.moved = true
        if externalTop && !scroll.scrolling && !scroll.animating {
          scroll.settledPlace = scroll.place
          if scroll.trail.contains(scroll.place) {
            scroll.trail.removeAll { $0 == scroll.place }
          }
          remember(sync: false)
        }
      }
    )
    .scrollDismissesKeyboard(.interactively)
    .overlay(alignment: .leading) {
      if spread.map {
        ReaderMinimap(
          story: story, scroll: scroll, cursor: cursor, follow: follow, jump: jump
        ) { target in
          reveal(target)
          cursor = target
        }
      }
    }
    .overlay(alignment: .top) { ReaderProgressBar(index: index, scroll: scroll) }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      ReaderFootBar(
        scroll: scroll, alongside: alongside, held: held, tooLong: tooLong,
        paragraphCount: story.paragraphs.count, release: release, goBack: goBack)
    }
    .background {
      ReaderScrollObserver(
        scroll: scroll,
        readingAhead: readingAhead,
        onReachPlace: { target in
          guard phase == .active, account.canPrepare(story),
            (try? await Task.sleep(for: .seconds(2))) != nil
          else { return }
          await alongside.reached(target, in: story, account: account)
        },
        onThink: { await think() })
    }
  }

  private func across(_ block: some View, _ spread: PageSpread, whole: Bool = false) -> some View {
    let inset = type.choice.width == 520 ? 35.0 : type.choice.width == 800 ? 14 : 23
    return block.frame(maxWidth: .infinity, alignment: .leading)
      .padding(.leading, spread.lead).padding(.trailing, whole ? 0 : spread.side)
      .frame(maxWidth: spread.lead + spread.text + spread.side)
      .padding(.horizontal, spread.wide ? 0 : inset).frame(maxWidth: .infinity)
  }

  @ViewBuilder private func beside(_ row: [Int], _ spread: PageSpread, firstLine: Int?) -> some View {
    let text = line(row, wide: spread.wide, firstLine: firstLine).overlay(alignment: .leading) {
      if cursor.map(row.contains) == true {
        Rectangle().fill(DeskColor.ink).frame(width: 2).offset(x: -12).accessibilityHidden(true)
      }
    }
    if spread.wide {
      SpreadRow(column: spread.column) {
        text
        SideNotes(story: story, indices: row, conversations: conversations, panels: panels)
      }
    } else {
      text
    }
  }

  private func wayBackTitle(_ index: Int) -> String {
    index <= 0
      ? "Back to the beginning"
      : story.paragraphs.indices.contains(index) ? "Back to ¶\(index + 1)" : "Back to the end"
  }

  private var scrollingPaper: some View {
    paper
      .onScrollPhaseChange { _, phase in
        if phase == .interacting {
          follow = false
          scroll.animating = false
          scroll.cancelIdleSave()
          library.scrolling = true
          if !scroll.scrolling {
            scroll.scrolling = true
            scroll.sampler.start()
            ReaderDiagnostics.shared.beginScrollSession(paragraphCount: story.paragraphs.count)
          }
        } else if (phase == .animating || phase == .decelerating) && !scroll.scrolling && !follow {
          scroll.animating = true
        }
        if phase == .idle {
          library.scrolling = false
          if scroll.endScrolling() {
            if scroll.trail.contains(scroll.place) {
              scroll.trail.removeAll { $0 == scroll.place }
            }
            scroll.settledPlace = scroll.place
            scroll.scheduleIdleSave { remember(sync: false) }
          } else if scroll.animating {
            scroll.animating = false
            if scroll.trail.contains(scroll.place) {
              scroll.trail.removeAll { $0 == scroll.place }
            }
            scroll.settledPlace = scroll.place
            scroll.scheduleIdleSave { remember(sync: false) }
          }
        }
      }
      .onAppear {
        PassageLabelPool.shared.prewarm()
        PassageTextPool.shared.prewarm(count: 4)
        guard !placed else { return }
        placed = true
        if startAt != nil && player.story?.id == story.id && startAt == player.index {
          follow = true
        }
        let start = startAt ?? story.position
        if !follow && start != story.position { scroll.trail = [story.position] }
        scroll.place = (0...story.paragraphs.count).contains(start) ? start : 0
        scroll.settledPlace = scroll.place
        scroll.scrollTo(id: startAt == nil && scroll.place == 0 ? -1 : story.lead(scroll.place))
        if scroll.place > 0 {
          scroll.programmaticUntil = CACurrentMediaTime() + 0.85
        }
        scroll.titleGone = scroll.place > 0
        ReaderDiagnostics.shared.recordReaderOpened(
          paragraphIndex: scroll.place, paragraphCount: story.paragraphs.count,
          savedPosition: story.position)
      }
      .task {
        for pause in [80, 250, 700] {
          guard (try? await Task.sleep(for: .milliseconds(pause))) != nil, !scroll.moved,
            !scroll.scrolling, scroll.place > 0
          else { return }
          let row = story.lead(scroll.place)
          scroll.scrollTo(id: row)
        }
      }
      .task(id: account.owner) {
        guard account.measuring(story.accountID), let sync = story.sync, sync.unit == nil,
          let owner = account.owner,
          owner == story.accountID
        else { return }
        do {
          let source: PageSource? = try await account.mutate(
            "readingPages:prepareSource",
            [
              "articleId": sync.article, "timeZone": TimeZone.current.identifier,
              "paragraphs": story.paragraphs,
            ])
          await library.waitUntilNotScrolling()
          guard !Task.isCancelled, story.accountID == owner, story.sync?.article == sync.article
          else { return }
          if story.pageSource != source { story.pageSource = source }
        } catch { return }
      }
      .task(id: phase) { await measureReading() }
      .onChange(of: phase) { _, now in
        if now == .background { remember(sync: true) }
      }
      .onChange(of: panels.current?.id) { scroll.lastActivity = Date() }
      .task(id: readingAhead(0)) {
        guard account.canAnswer(story), story.sync != nil else { return }
        await account.enrich(story.id)
        guard phase == .active, account.canPrepare(story) else { return }
        await alongside.open(story, account: account)
      }
      .onDisappear {
        scroll.cancelIdleSave()
        library.scrolling = false
        scroll.endScrolling()
        conversations.stopAll()
        story.tidyThreads()
        remember(sync: true)
        ReaderDiagnostics.shared.recordReaderClosed(
          paragraphIndex: story.position, paragraphCount: story.paragraphs.count)
      }
  }

  private var docks: Bool { breadth == .regular && !size.isAccessibilitySize }

  private var desk: some View {
    HStack(spacing: 0) {
      playback
      if docks && notesOpen {
        Rectangle().fill(DeskColor.rule).frame(width: 1).ignoresSafeArea()
        notesPane(docked: true) { notesOpen = false }.frame(width: 360)
          .accessibilityElement(children: .contain).accessibilityIdentifier("notes-pane")
      }
    }
  }

  private func openNotes() {
    if docks { notesOpen.toggle() } else { panels.show(.notes) }
  }

  private func notesPane(docked: Bool = false, close: @escaping () -> Void) -> some View {
    ArticleNotes(story: storyBinding, docked: docked, editorOpen: $noteEditorOpen, close: close) {
      index in
      notesHeight = .medium
      jump(to: index)
    } openThread: { thread in
      panels.show(thread.paragraph.map { .passage(Passage(id: $0, answer: thread.id)) } ?? .ask)
    } visit: {
      follow($0)
    }
  }

  var body: some View {
    let _ = ReaderDiagnostics.shared.recordReaderBodyEvaluation()
    desk
      .onChange(of: docks) {
        guard !docks, notesOpen else { return }
        notesOpen = false
        panels.show(.notes)
      }
      .question("Write new margin notes?", isPresented: $rewriting) {
        Button("Write new notes", role: .destructive) {
          let here = story
          Task { await alongside.rewrite(here, account: account) }
        }
        Button("Keep these", role: .cancel) {}
      } message: {
        Text(
          "The notes you have not answered are replaced. Notes you answered or kept stay."
        )
      }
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
      .onKeyPress(.return) { openPassage() ? .handled : .ignored }
      .keys(
        actions,
        when: panels.current == nil && voiceStart == nil && !rewriting && !noteEditorOpen)
      .task { arrive() }
      .sheet(item: $panels.current, onDismiss: panels.closed) { panel in
        sheet(panel).tint(DeskColor.ink).foregroundStyle(DeskColor.ink)
          .onAppear(perform: panels.appeared)
      }
  }

  private var here: Int {
    min(max(0, cursor ?? currentLine ?? scroll.place), max(0, story.paragraphs.count - 1))
  }

  private func openPassage() -> Bool {
    guard panels.current == nil, voiceStart == nil, !rewriting, !noteEditorOpen else {
      return false
    }
    let i = here
    guard story.paragraphs.indices.contains(i) else { return false }
    panels.show(.passage(Passage(id: i)))
    return true
  }

  private var actions: [KeyAction] {
    let speaking = player.story?.id == story.id
    let ask = { (mode: AnswerThread.Mode?) in
      panels.show(.passage(Passage(id: here, asking: mode)))
    }
    return [
      KeyAction("Next paragraph", "j") { step(1) },
      KeyAction("Previous paragraph", "k") { step(-1) },
      KeyAction("Open the paragraph", .return) { ask(nil) },
      KeyAction("Open the note beside it", "o") { openBeside() },
      KeyAction("Next margin note", "m") { stepNote(1) },
      KeyAction("Previous margin note", "m", .shift) { stepNote(-1) },
      KeyAction("Explain", "e") { ask(.explain) },
      KeyAction("Simplify", "s") { ask(.simplify) },
      KeyAction("Define", "d") { panels.show(.define(Passage(id: here))) },
      KeyAction("Ask about the paragraph", "a") { ask(nil) },
      KeyAction("Highlight", "h") {
        if story.marks.contains(here) { story.marks.remove(here) } else { story.marks.insert(here) }
        library.save()
      },
      KeyAction("Summary", "u") {
        summaryOpen.toggle()
        if summaryOpen { jump(to: -1) }
      },
      KeyAction("Notes", "n") { openNotes() },
      KeyAction("Love", "v") { choose(.love) },
      KeyAction("Rate", "r") { choose(.rate) },
      KeyAction("Reading style", ",") { panels.show(.style) },
      KeyAction("Map and search", "/") { panels.show(.map) },
      KeyAction("Map and search", "f", .command) { panels.show(.map) },
      KeyAction("Back to where you were", .delete) { goBack() },
      KeyAction("Listen", "l") { listen() },
      KeyAction("Close the article", "[", .command) { dismiss() },
    ]
      + KeyAction.help { panels.show(.keys) }
      + (speaking
        ? [
          KeyAction("Pause or resume", "p") { player.toggle() },
          KeyAction("Previous paragraph read aloud", "[") { player.previous() },
          KeyAction("Next paragraph read aloud", "]") { player.seek(player.index + 1) },
        ] : [])
  }

  private func step(_ direction: Int) {
    guard !story.paragraphs.isEmpty else { return }
    let next = cursor == nil && scroll.place <= 0 && direction > 0 ? 0 : here + direction
    guard story.paragraphs.indices.contains(next) else { return }
    follow = false
    move(to: next)
    cursor = next
    remember(sync: false)
    spoken = next
  }

  private func missingSheet(_ message: String) -> some View {
    NavigationStack {
      PaperBlank("Nothing to open", systemImage: "doc.text", description: Text(message))
        .onPaper()
        .toolbar { Button("Done") { panels.current = nil } }
        .escape { panels.current = nil }
    }
  }

  private func openBeside() {
    switch story.beside(here).first {
    case .remark(let remark): panels.show(.remark(remark))
    case .note(let note): panels.show(.note(NoteDraft(note: note)))
    case .thread(let thread): panels.show(.passage(Passage(id: here, answer: thread.id)))
    case .own, .kept, .pencil: panels.show(.passage(Passage(id: here)))
    case nil: return
    }
  }

  private func stepNote(_ direction: Int) {
    guard
      let next = story.remark(
        after: stepped, at: here, including: cursor == nil, direction: direction)
    else { return }
    jump(to: next.paragraph)
    cursor = next.paragraph
    stepped = next.id
    panels.show(.remark(next))
  }

  @ViewBuilder private func sheet(_ panel: ReaderPanel) -> some View {
    switch panel {
    case .options:
      ArticleOptions(choices: choices) { choice in
        if case .show(let next) = choice {
          panels.show(next)
        } else {
          panels.close { choose(choice) }
        }
      }
    case .map: ArticleMap(story: story, position: max(0, scroll.place), jump: jump)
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
        }.escape { panels.current = nil }
      }
    case .keys: KeySheet()
    case .share: ArticleSharing(story: story)
    case .delete:
      ArticleDeletion(story: story) {
        let reading = player.story?.remoteID.map { OfflineCopies.part($0).article }
        if reading != nil, reading == story.sync?.article { player.stop() }
        panels.close { dismiss() }
      }
    case .ask:
      ArticleAsk(
        story: storyBinding, conversations: conversations, question: question(-1), jump: jump,
        visit: follow)
    case .notes:
      notesPane { panels.current = nil }
        .presentationDetents([.medium, .large], selection: $notesHeight)
        .presentationDragIndicator(.visible)
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
    case .unsubscribe:
      if let feed = story.feed, let owner = account.owner {
        FeedRemoval(
          feed: FeedSubscription(feed), model: FeedSubscriptions(account: account, owner: owner)
        ) {
          story.feed = nil
          library.save()
        }
      } else {
        missingSheet("This source is no longer attached to the article.")
      }
    case .passage(let passage) where !story.paragraphs.indices.contains(passage.id):
      missingSheet("This passage is no longer available.")
    case .passage(let passage):
      Margin(
        story: storyBinding, index: passage.id, selected: passage.selected, reach: passage.reach,
        conversations: conversations, question: question(passage.id), answer: passage.answer,
        asking: passage.asking, followUp: passage.followUp,
        jump: jump, visit: follow,
        listen: { panels.close { listen(at: passage.id) } },
        study: story.scripture != nil ? { panels.show(.word(passage)) } : nil)
    case .define(let passage):
      PassageDefinition(
        story: story, paragraph: passage.id,
        selection: chosen(passage) ?? "", offset: passage.selected?.location,
        followUp: { thread in
          panels.show(
            .passage(
              Passage(id: passage.id, selected: passage.selected, answer: thread.id, followUp: true)
            ))
        }, settled: settle
      )
    case .study: DeepStudy(story: story, jump: jump)
    case .word(let passage):
      WordStudy(story: story, paragraph: passage.id, word: chosen(passage))
    case .remark(let remark):
      RemarkSheet(story: storyBinding, remark: remark, jump: jump, visit: follow, reveal: reveal)
    case .note(let draft): NoteEditor(story: storyBinding, draft: draft)
    case .link(let link): LinkSheet(link: link, open: visit)
    case .summaryWord(let argument):
      SummaryWord(argument: argument) { panels.show(.summaryMeaning($0)) }
    case .summaryMeaning(let word):
      SummaryMeaning(story: storyBinding, word: word, conversations: conversations, visit: follow)
    }
  }

  private func chosen(_ passage: Passage) -> String? {
    passage.selected == nil ? nil : passage.selection(in: story)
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
      if let remark = story.remark(copiedBy: thread) {
        panels.show(.remark(remark))
        return
      }
      panels.show(thread.paragraph.map { .passage(Passage(id: $0, answer: thread.id)) } ?? .ask)
    }
  }

  private var playback: some View {
    scrollingPaper
      .onChange(of: player.completed) { _, id in
        if follow && id == story.id { move(to: story.paragraphs.count) }
      }
      .question(
        "Listen from this passage",
        isPresented: Binding(get: { voiceStart != nil }, set: { if !$0 { voiceStart = nil } }),
        presenting: voiceStart
      ) { start in
        Button("Account voice") { play(start, online: true) }
        Button("Device voice") { play(start, online: false) }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text(
          "Account voice sends the article to the voice service in your settings, which may charge you. Device voice is free and works offline."
        )
      }
      .task(
        id: phase == .active && player.story?.id == story.id && player.playing && player.natural
      ) {
        guard phase == .active, player.story?.id == story.id else { return }
        await player.followRecording()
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
      .onChange(of: story.favorite) { Feedback.shared.tap() }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          if !story.paragraphs.isEmpty {
            Button {
              panels.show(.map)
            } label: {
              ReaderToolbarTitle(
                title: story.bookPart ?? story.title,
                count: story.paragraphs.count,
                follow: follow,
                scroll: scroll)
            }.buttonStyle(.plain)
          }
        }
        ToolbarItemGroup(placement: .primaryAction) { readerControls }
      }
  }

  private func landmarkTitle(_ index: Int) -> String {
    let excerpt = String(story.paragraphs[index].prefix(30))
    return "¶ \(index + 1)  \(excerpt)"
  }

  @ViewBuilder private var readerControls: some View {
    Button("Reading style", systemImage: "textformat.size") { panels.show(.style) }
    ReaderArticleMenu(scroll: scroll, makeChoices: choices(away:), choose: choose)
  }

  private var choices: ArticleChoices { choices(away: scroll.trail.last) }

  private func choices(away: Int?) -> ArticleChoices {
    ArticleChoices(
      sheet: size.isAccessibilitySize, finished: story.finished, favorite: story.favorite,
      saved: story.saved == true,
      chapters: story.remoteID?.contains("?unit=") == true,
      following: player.story?.id == story.id && !follow,
      rewriting: story.sync.flatMap {
        $0.unit == nil && account.owner == story.accountID ? alongside.writing : nil
      },
      adding: canAddNotes ? alongside.writing : nil,
      article: story.sync?.article,
      sharing: story.canBeShared,
      deletion: story.canBeDeleted
        ? "Delete \(story.sync?.unit == nil ? "article" : "book")…" : nil,
      url: story.url,
      paragraphs: story.url == nil ? story.paragraphs : [],
      away: away.map(wayBackTitle),
      landmarks: landmarks.prefix(5).map { .init(id: $0, title: landmarkTitle($0)) })
  }

  private func choose(_ choice: ArticleChoice) {
    switch choice {
    case .finish: finish()
    case .love:
      story.favorite.toggle()
      library.save()
    case .save:
      story.saved = !(story.saved ?? false)
      library.save()
    case .rate: jump(to: story.paragraphs.count)
    case .rewrite: rewriting = true
    case .more:
      let here = story
      let index = max(0, currentLine ?? scroll.place)
      Task { await alongside.more(here, at: index, account: account) }
    case .follow: listen()
    case .listen: listen(at: max(0, scroll.place))
    case .copy:
      if let sync = story.sync { UIPasteboard.general.url = AccountCopy.address(sync.article) }
    case .back: goBack()
    case .show(.notes): openNotes()
    case .show(let panel): panels.show(panel)
    case .jump(let index): jump(to: index)
    }
  }

  func header(_ index: StoryIndex) -> some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 16) {
        Text(story.source).font(.subheadline.weight(.semibold)).foregroundStyle(DeskColor.muted)
        Text(story.title).font(.system(.largeTitle, design: .serif, weight: .bold))
          .accessibilityAddTraits(.isHeader)
      }
      .onScrollVisibilityChange(threshold: 0.02) { visible in
        let wasGone = scroll.titleGone
        if scroll.titleGone == visible { scroll.titleGone = !visible }
        let externalReturnToTop =
          visible && wasGone && !follow && scroll.place > 0
          && CACurrentMediaTime() > scroll.programmaticUntil
        if visible && (scroll.animating || externalReturnToTop) {
          scroll.place = 0
          scroll.moved = true
          if !scroll.scrolling && !scroll.animating {
            scroll.settledPlace = 0
            if scroll.trail.contains(0) {
              scroll.trail.removeAll { $0 == 0 }
            }
            remember(sync: false)
          }
        }
      }
      if let part = story.bookPart {
        Button(part, systemImage: "list.bullet") { panels.show(.chapters) }
          .buttonStyle(RoomyButton())
      }
      HStack(spacing: 14) {
        ReaderHeaderTime(index: index, scroll: scroll, pageEstimate: pageEstimate(index))
        Button(
          player.story?.id == story.id ? "Follow along" : "Listen",
          systemImage: "headphones"
        ) { listen() }.buttonStyle(RoomyButton())
      }.font(.subheadline)
      if story.scripture?.displayVersionId != nil {
        Text("Listening reads the World English Bible.").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
      ArticleHead(
        story: story, panels: panels, alongside: alongside, visit: visit,
        rate: { jump(to: story.paragraphs.count) })
      ReaderPagesToday(scroll: scroll)
      if story.scripture != nil {
        let studies = account.canAnswer(story) && story.sync != nil
        EditionBar(story: story, display: edition, turn: turn) {
          if studies {
            Button("Study this passage", systemImage: "text.magnifyingglass") {
              panels.show(.study)
            }
            Button("Word study", systemImage: "character.book.closed") {
              panels.show(.word(Passage(id: max(0, currentLine ?? scroll.place))))
            }
          }
        }
        if studies { PausedNotes(story: story) }
      }
      ArgumentPanel(story: storyBinding, open: $summaryOpen, jump: jump) {
        if let argument = story.argument { panels.show(.summaryWord(argument)) }
      }
      Divider()
    }
  }

  private func pageEstimate(_ index: StoryIndex) -> String {
    guard story.accountID != nil, story.sync?.unit == nil else { return "" }
    let words = story.pageSource.map { $0.paragraphWords.reduce(0, +) } ?? index.totalWords
    return " · about \(RoomPages.format(words)) pages"
  }

  var gap: CGFloat { type.choice.indented ? 8 : 22 }

  @ViewBuilder private func line(_ row: [Int], wide: Bool, firstLine: Int?) -> some View {
    if row.count == 1 {
      paragraph(row[0], aside: wide, opening: row[0] == firstLine)
    } else {
      VStack(alignment: .leading, spacing: 10) {
        TableRow(story: story, cells: row) { paragraph($0, cell: true, opening: $0 == firstLine) }
        if margins && !wide {
          ForEach(row, id: \.self) { index in
            BesideText(story: story, index: index, conversations: conversations, panels: panels)
          }
        }
      }
    }
  }

  private func hold(_ i: Int, _ range: NSRange) {
    tooLong = false
    held = PassageInk(
      paragraph: i, text: (story.paragraphs[i] as NSString).substring(with: range),
      offset: range.location, kind: "underline", color: "graphite")
  }

  private func release() {
    held = nil
    tooLong = false
  }

  private func span(to i: Int, _ range: NSRange) -> PassageSpan? {
    guard let held, let first = held.range(in: story.paragraphs[held.paragraph]) else { return nil }
    let span = PassageSpan(held.paragraph, first, through: i, range)
    guard story.words(in: span).utf8.count <= 32_000 else {
      tooLong = true
      return nil
    }
    release()
    return span
  }

  private func mark(_ i: Int, _ range: NSRange, _ kind: String, _ color: String) {
    if held == nil {
      story.mark(i, range: range, kind: kind, color: color)
    } else if let span = span(to: i, range) {
      story.mark(span, kind: kind, color: color)
    }
    library.save()
  }

  private func ask(_ i: Int, _ range: NSRange) {
    if held == nil {
      panels.show(.passage(Passage(id: i, selected: range)))
    } else if let span = span(to: i, range) {
      panels.show(
        .passage(
          Passage(
            id: span.start, selected: span.range(in: span.start, of: story), reach: span)))
    }
  }

  func paragraph(_ i: Int, cell: Bool = false, aside: Bool = false, opening: Bool = false) -> some View {
    let marked = story.marks.contains(i)
    let speaking = player.story?.id == story.id && player.index == i
    return VStack(alignment: .leading, spacing: 10) {
      let words = story.pageSource?.nativeWords ?? story.pageSource?.paragraphWords
      let count = words?.indices.contains(i) == true ? words?[i] ?? 0 : 0
      if let pages = story.pdfPages, pages.indices.contains(i), i == 0 || pages[i - 1] != pages[i] {
        Text("Page \(pages[i])").font(.caption).foregroundStyle(DeskColor.muted)
      }
      if numbers && !cell {
        Text("¶ \(i+1)").font(.caption.monospacedDigit()).foregroundStyle(DeskColor.muted)
      }
      PassageLine(
        story: story, index: i, size: base * type.choice.scale, opening: opening,
        verse: edition.verses[i], speaking: speaking,
        followVoice: follow && speaking && !cell
          ? { destination in
            guard follow, !scroll.scrolling, player.index == i, player.story?.id == story.id else {
              return
            }
            scroll.scrollTo(y: destination, animated: !reduceMotion)
          } : nil,
        remarks: margins ? story.remarks(at: i) : [],
        openMargin: { panels.show(.passage(Passage(id: i))) },
        mark: { mark(i, $0, $1, $2) },
        define: { panels.show(.define(Passage(id: i, selected: $0))) },
        ask: { ask(i, $0) }, visit: follow, held: held, extend: { hold(i, $0) },
        choice: type.choice, theme: look.theme
      )
      .modifier(VisibleCellsTracker(count: count, index: i, scroll: scroll))
      .modifier(OnScreenTracker(enabled: spread.map, index: i, scroll: scroll))
      .onDisappear {
        scroll.forgetVisibleCells(at: i)
        if spread.map { scroll.onScreen.remove(i) }
      }
      if let verse = edition.beside[i] {
        VStack(alignment: .leading, spacing: 4) {
          if let heading = verse.heading {
            Text(heading).font(.subheadline.bold()).foregroundStyle(DeskColor.ink)
              .accessibilityAddTraits(.isHeader)
          }
          Text(verse.text).font(Font(type.choice.face.font(base * type.choice.scale * 0.86)))
            .lineSpacing(5).foregroundStyle(DeskColor.soft)
          EditionFootnotes(verse: verse)
          Text(edition.other?.abbreviation ?? "").font(.caption2).foregroundStyle(DeskColor.muted)
        }
        .padding(.leading, 16)
        .overlay(alignment: .leading) { Rectangle().fill(DeskColor.rule).frame(width: 1) }
      }
      if margins && !cell && !aside {
        BesideText(story: story, index: i, conversations: conversations, panels: panels)
      }
    }
    .contentShape(Rectangle())
    .onTapGesture { panels.show(.passage(Passage(id: i))) }
    .accessibilityAddTraits(.isButton).accessibilityFocused($spoken, equals: i)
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
    scroll.endScrolling()
    scroll.scrollTo(id: story.lead(index))
    scroll.place = index
    scroll.settledPlace = index
    cursor = nil
    stepped = nil
    scroll.moved = true
  }

  func jump(to index: Int) {
    let here = max(0, scroll.place)
    if here != max(0, index), scroll.trail.last != here {
      scroll.trail = (scroll.trail + [here]).suffix(5)
    }
    follow = false
    move(to: index)
    remember(sync: false)
    spoken = index
  }

  private func reveal(_ index: Int) {
    if scroll.trail.isEmpty, scroll.place != index { scroll.trail = [max(0, scroll.place)] }
    follow = false
    move(to: index)
    remember(sync: false)
  }

  private func goBack() {
    guard let last = scroll.trail.popLast() else { return }
    follow = false
    move(to: last)
    remember(sync: false)
    spoken = last
  }

  private var canAddNotes: Bool {
    story.scripture == nil && account.canAnswer(story) && story.sync != nil
      && story.remarks?.isEmpty == false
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
    let target = index ?? (story.audioPosition > 0 ? story.audioPosition : max(0, scroll.place))
    if canUseAccountVoice { voiceStart = target } else { play(target, online: false) }
  }

  func play(_ target: Int, online: Bool) {
    follow = true
    player.start(story, at: target, account: online ? account : nil)
    move(to: player.index)
  }

  func remember(sync: Bool = true) {
    scroll.cancelIdleSave()
    var positionChanged = false
    if scroll.moved && !story.paragraphs.isEmpty {
      let next = min(max(0, scroll.place), story.paragraphs.count - 1)
      if story.position != next {
        story.position = next
        positionChanged = true
      }
    }
    onPositionSaved(story.position)
    ReaderDiagnostics.shared.recordReaderRemember(
      moved: scroll.moved, place: scroll.place, savedPosition: story.position,
      scrolling: scroll.scrolling)
    if sync {
      library.save()
    } else if positionChanged {
      library.saveAside()
    }
  }

  func finish() {
    remember(sync: true)
    scroll.moved = false
    scroll.endScrolling()
    follow = false
    story.finished.toggle()
    if !story.finished { story.position = 0 }
    library.save()
    dismiss()
  }

  func think() async {
    let owner = account.owner
    guard phase == .active, margins, suggestions,
      OfflineModels.shared.available || account.canSuggest(story),
      (try? await Task.sleep(for: .seconds(1.5))) != nil
    else {
      return
    }
    let start = scroll.place <= 0 ? 0 : scroll.place + 1
    let used = considered.union((story.pencil ?? [:]).keys)
    let ahead = (start..<start + 6).filter { index in
      story.paragraphs.indices.contains(index) && story.paragraphs[index].count >= 120
        && !used.contains { abs($0 - index) < 3 }
    }
    guard let index = ahead.max(by: { story.paragraphs[$0].count < story.paragraphs[$1].count })
    else { return }
    considered.insert(index)
    let identity = story.id
    let lines = story.paragraphs
    let notes = Insights.related(to: lines[index], in: ownNotes(except: index))
    let request = MarginThoughts.remarkRequest(
      lines, at: index, title: story.title, notes: notes)
    let cloud: (() async throws -> String?)? =
      owner == account.owner && account.canSuggest(story)
        && cloudThoughts < MarginThoughts.cloudLimit
      ? {
        cloudThoughts += 1
        return try MarginThoughts.remark(
          try await account.suggest(request, in: story), notes: notes)
      } : nil
    let device: (() async throws -> String?)? =
      OfflineModels.shared.available
      ? { try await Insights.consider(lines, at: index, notes: notes) } : nil
    do {
      let remark = try await Companion.first(cloud: cloud, device: device).value
      try Task.checkCancellation()
      await library.waitUntilNotScrolling()
      try Task.checkCancellation()
      guard story.id == identity, account.owner == owner, margins, suggestions, let remark,
        story.pencil?[index] == nil
      else { return }
      var pencil = story.pencil ?? [:]
      pencil[index] = remark
      story.pencil = pencil
      library.saveAside()
    } catch {
      if Task.isCancelled { considered.remove(index) }
    }
  }

  func ownNotes(except index: Int) -> [OwnNote] {
    Insights.notes(for: story, among: library.stories, except: index)
  }
}

extension Insights {
  static func notes(for story: Story, among stories: [Story], except index: Int) -> [OwnNote] {
    stories.filter { $0.accountID == story.accountID }.flatMap { item in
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

private struct ReaderScrollPositionModifier: ViewModifier {
  let scroll: ReaderScrollState
  let onTopChanged: (Int?) -> Void
  @State private var position = ScrollPosition(idType: Int.self)

  private func applyCommand() {
    guard let command = scroll.pendingCommand else { return }
    scroll.pendingCommand = nil
    switch command {
    case .id(let target):
      position.scrollTo(id: target, anchor: .top)
    case .y(let y, let animated):
      if animated {
        withAnimation(.easeInOut(duration: 0.24)) { position.scrollTo(y: y) }
      } else {
        position.scrollTo(y: y)
      }
    }
  }

  func body(content: Content) -> some View {
    content
      .scrollPosition($position, anchor: .top)
      .onAppear { applyCommand() }
      .onChange(of: scroll.commandNonce) { applyCommand() }
      .onChange(of: position.viewID(type: Int.self)) { _, value in
        onTopChanged(value)
      }
  }
}

private struct ReaderArticleMenu: View {
  let scroll: ReaderScrollState
  let makeChoices: (Int?) -> ArticleChoices
  let choose: (ArticleChoice) -> Void

  var body: some View {
    ArticleMenu(choices: makeChoices(scroll.trail.last), choose: choose).equatable()
  }
}

private struct LineAtFocusTracker: ViewModifier {
  let enabled: Bool
  let index: Int
  let scroll: ReaderScrollState

  func body(content: Content) -> some View {
    if enabled {
      content.onGeometryChange(for: Bool.self) { proxy in
        guard let height = proxy.bounds(of: .scrollView)?.height else { return false }
        let rect = proxy.frame(in: .scrollView)
        return rect.minY <= height * 0.4 && rect.maxY + 22 > height * 0.4
      } action: { active in
        if active, scroll.lineAtFocus != index {
          ReaderDiagnostics.shared.recordLineAtFocusUpdate()
          scroll.lineAtFocus = index
        }
      }
    } else {
      content
    }
  }
}

private struct ReaderToolbarTitle: View {
  let title: String
  let count: Int
  let follow: Bool
  let scroll: ReaderScrollState

  var body: some View {
    ReaderPlace(
      title: title,
      showTitle: scroll.titleGone,
      index: scroll.currentLine(follow: follow) ?? scroll.place,
      count: count)
  }
}

private struct ReaderHeaderTime: View {
  let index: StoryIndex
  let scroll: ReaderScrollState
  let pageEstimate: String

  var body: some View {
    let place = scroll.titleGone ? 0 : max(0, scroll.place)
    let timeLeft =
      place > 0 && place < index.paragraphCount
      ? "About \(index.minutes(from: place)) min left"
      : "\(index.minutes(from: 0)) min read"
    Text(timeLeft + pageEstimate).foregroundStyle(DeskColor.muted)
  }
}

private struct ReaderPagesToday: View {
  let scroll: ReaderScrollState

  var body: some View {
    PagesToday(revision: max(0, scroll.settledPlace) / 5)
  }
}

private struct ReaderMinimap: View {
  let story: Story
  let scroll: ReaderScrollState
  let cursor: Int?
  let follow: Bool
  let jump: (Int) -> Void
  let reveal: (Int) -> Void

  var body: some View {
    ParagraphMap(
      story: story,
      current: max(0, cursor ?? scroll.currentLine(follow: follow) ?? scroll.place),
      visible: scroll.inView,
      jump: jump,
      glide: reveal)
  }
}

private struct ReaderProgressBar: View {
  let index: StoryIndex
  let scroll: ReaderScrollState

  var body: some View {
    ReadingLine(share: index.share(before: max(0, scroll.place)))
  }
}

private struct ReaderFootBar: View {
  let scroll: ReaderScrollState
  let alongside: Alongside
  let held: PassageInk?
  let tooLong: Bool
  let paragraphCount: Int
  let release: () -> Void
  let goBack: () -> Void

  private func wayBackTitle(_ index: Int) -> String {
    index <= 0
      ? "Back to the beginning"
      : (0..<paragraphCount).contains(index) ? "Back to ¶\(index + 1)" : "Back to the end"
  }

  var body: some View {
    let telling = scroll.titleGone && alongside.telling
    if held != nil {
      HStack(spacing: 14) {
        Text(
          tooLong
            ? "That passage is too long. Select an earlier end."
            : "Select the words where the passage ends."
        ).font(.subheadline).foregroundStyle(DeskColor.ink)
        Spacer()
        Button("Cancel") { release() }.buttonStyle(DeskLink())
      }
      .padding(.horizontal, 20).padding(.vertical, 8).background(DeskColor.chip)
      .accessibilityElement(children: .contain)
    } else if telling || !scroll.trail.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        if telling {
          if let text = alongside.problem ?? alongside.notice {
            HStack(spacing: 4) {
              Text(text).fixedSize(horizontal: false, vertical: true)
              Spacer(minLength: 8)
              Button("Dismiss", systemImage: "xmark") { alongside.settled() }
                .buttonStyle(RoomyIcon())
            }.font(.subheadline)
          } else if alongside.adding || alongside.writing {
            HStack(spacing: 10) {
              ProgressView()
              Text(alongside.adding ? "Looking for more to note…" : "Reading alongside you")
                .font(.subheadline)
            }.frame(minHeight: 44)
          }
        }
        if let last = scroll.trail.last {
          HStack(spacing: 4) {
            Button(wayBackTitle(last), systemImage: "arrow.uturn.backward", action: goBack)
              .buttonStyle(RoomyButton())
            Spacer(minLength: 8)
            Button("Stay here", systemImage: "xmark") { scroll.trail = [] }.buttonStyle(RoomyIcon())
          }.font(.subheadline).foregroundStyle(DeskColor.pencil)
        }
      }
      .padding(.leading, 20).padding(.trailing, 8).padding(.vertical, 2)
      .frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(DeskColor.ink).background(DeskColor.page)
      .overlay(alignment: .top) { Rectangle().fill(DeskColor.rule).frame(height: 1) }
    }
  }
}

private struct ReaderScrollObserver: View {
  let scroll: ReaderScrollState
  let readingAhead: (Int) -> Reader.ReadingAhead
  let onReachPlace: (Int) async -> Void
  let onThink: () async -> Void

  var body: some View {
    Color.clear
      .allowsHitTesting(false)
      .task(id: readingAhead(scroll.settledPlace)) { await onReachPlace(scroll.settledPlace) }
      .task(id: readingAhead(scroll.settledPlace / 3)) { await onThink() }
  }
}

private struct FocusRowDim: ViewModifier {
  let enabled: Bool
  let row: [Int]
  let scroll: ReaderScrollState
  let follow: Bool
  let playingRow: Bool
  let story: Story

  func body(content: Content) -> some View {
    if enabled {
      let active = scroll.currentLine(follow: follow) ?? story.lead(max(0, scroll.place))
      content.opacity(active != row[0] && !playingRow ? 0.46 : 1)
    } else {
      content
    }
  }
}

private struct VisibleCellsTracker: ViewModifier {
  let count: Int
  let index: Int
  let scroll: ReaderScrollState

  func body(content: Content) -> some View {
    if count > 0 {
      content.onGeometryChange(for: Range<Int>.self) { proxy in
        PageClock.visible(
          words: count, rect: proxy.frame(in: .scrollView),
          height: proxy.bounds(of: .scrollView)?.height ?? 0)
      } action: { cells in
        scroll.setVisibleCells(cells, at: index)
      }
    } else {
      content
    }
  }
}

private struct OnScreenTracker: ViewModifier {
  let enabled: Bool
  let index: Int
  let scroll: ReaderScrollState

  func body(content: Content) -> some View {
    if enabled {
      content.onScrollVisibilityChange(threshold: 0.01) { shown in
        ReaderDiagnostics.shared.recordOnScreenUpdate()
        if shown { scroll.onScreen.insert(index) } else { scroll.onScreen.remove(index) }
      }
    } else {
      content
    }
  }
}

private struct ReaderPlace: View {
  let title: String
  let showTitle: Bool
  let index: Int
  let count: Int

  var body: some View {
    let current = min(count, max(1, index + 1))
    VStack(spacing: 1) {
      if showTitle {
        Text(title).font(.system(.subheadline, design: .serif, weight: .medium)).lineLimit(1)
      } else {
        Label("Article map", systemImage: "list.bullet").font(.subheadline.weight(.medium))
      }
      if count > 1 {
        Text("¶ \(current) of \(count)").font(.caption2.monospacedDigit()).foregroundStyle(
          DeskColor.muted)
      }
    }
    .frame(minHeight: 44)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Article map for \(title)")
    .accessibilityValue("Paragraph \(current) of \(count)")
  }
}

struct ReadingLine: View {
  let share: Double

  var body: some View {
    Rectangle()
      .fill(DeskColor.muted)
      .opacity(0.7)
      .frame(maxWidth: .infinity)
      .frame(height: 2)
      .scaleEffect(x: min(1, max(0, share)), y: 1, anchor: .leading)
      .animation(.easeOut(duration: 0.15), value: share)
      .accessibilityHidden(true)
  }
}

extension Story {
  func lead(_ index: Int) -> Int {
    guard case .cell = looks?[index]?.block else { return index }
    return LineLook.rows(looks, count: paragraphs.count).first { $0.contains(index) }?.first
      ?? index
  }

  func share(before index: Int) -> Double {
    let total = paragraphs.reduce(0) { $0 + $1.utf8.count }
    guard total > 0 else { return 0 }
    return Double(paragraphs.prefix(index).reduce(0) { $0 + $1.utf8.count }) / Double(total)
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
