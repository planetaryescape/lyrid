import AppIntents
import Foundation

struct StoryEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Article"
  static let defaultQuery = StoryQuery()

  let id: UUID
  let title: String
  let source: String
  let minutes: Int?

  init(locked id: UUID) {
    self.id = id
    title = "Locked article"
    source = "Open Marginalia to unlock it"
    minutes = nil
  }

  init(_ story: Story) {
    id = story.id
    title = story.title
    source = story.source
    minutes = story.remainingMinutes
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(title)", subtitle: "\(minutes.map { "\(source) · \($0) min" } ?? source)")
  }
}

struct StoryQuery: EntityStringQuery {
  @MainActor func entities(for ids: [UUID]) async throws -> [StoryEntity] {
    Self.entities(ids, in: Library.shared.stories, settled: DeskEntrance.shared.settled)
  }

  static func entities(_ ids: [UUID], in stories: [Story], settled: Bool) -> [StoryEntity] {
    let found = Dictionary(stories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return ids.compactMap { id in
      if let story = found[id] { return StoryEntity(story) }
      return settled ? nil : StoryEntity(locked: id)
    }
  }

  @MainActor func entities(matching term: String) async throws -> [StoryEntity] {
    Library.shared.stories.filter {
      $0.title.localizedStandardContains(term) || $0.source.localizedStandardContains(term)
    }.prefix(40).map(StoryEntity.init)
  }

  @MainActor func suggestedEntities() async throws -> [StoryEntity] {
    Library.shared.stories.filter { !$0.finished }.prefix(40).map(StoryEntity.init)
  }
}

enum ReadingTimeChoice: String, AppEnum {
  case five, ten, twenty, open

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Reading time"
  static let caseDisplayRepresentations: [ReadingTimeChoice: DisplayRepresentation] = [
    .five: "5 minutes", .ten: "10 minutes", .twenty: "20 minutes", .open: "30 minutes or more",
  ]

  var minutes: Int {
    switch self {
    case .five: 5
    case .ten: 10
    case .twenty: 20
    case .open: 30
    }
  }
}

struct FindReadingIntent: AppIntent {
  static let title: LocalizedStringResource = "Find something to read"
  static let description = IntentDescription(
    "Opens your desk with one piece that fits the time you have.", categoryName: "Read")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @Parameter(title: "Time", requestValueDialog: "How much time do you have?")
  var time: ReadingTimeChoice

  static var parameterSummary: some ParameterSummary {
    Summary("Find something to read in \(\.$time)")
  }

  @MainActor func perform() async throws -> some IntentResult {
    DeskDoor.shared.errand = .time(time.minutes)
    return .result()
  }
}

struct OpenArticleIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open article"
  static let description = IntentDescription(
    "Opens an article saved on this device.", categoryName: "Read")

  @Parameter(title: "Article") var target: StoryEntity

  @MainActor func perform() async throws -> some IntentResult {
    DeskDoor.shared.errand = .story(target.id)
    return .result()
  }
}

struct ListenToArticleIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Listen to article"
  static let description = IntentDescription(
    "Reads an article aloud with the device voice, from your place.", categoryName: "Listen")
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @Parameter(title: "Article") var article: StoryEntity

  static var parameterSummary: some ParameterSummary { Summary("Listen to \(\.$article)") }

  @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
    .result(dialog: try await listen(article.id))
  }
}

struct SaveArticleIntent: AppIntent {
  static let title: LocalizedStringResource = "Save article"
  static let description = IntentDescription(
    "Downloads a web article so you can read it offline.", categoryName: "Save")
  static let supportedModes: IntentModes = .background

  @Parameter(title: "Link", requestValueDialog: "Which link do you want to save?") var link: URL

  static var parameterSummary: some ParameterSummary { Summary("Save \(\.$link) to Marginalia") }

  @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
    guard link.isArticle else { throw ReaderError.invalid }
    try Inbox.save(link)
    let library = Library.shared
    await library.receive()
    let saved = library.stories.first { $0.url?.secured == link.secured }
    guard let saved else {
      return .result(dialog: "Saved. The text downloads the next time you open Marginalia.")
    }
    return .result(dialog: "Saved “\(saved.title)”. It’s ready to read offline.")
  }
}

struct MarginaliaShortcuts: AppShortcutsProvider {
  static let shortcutTileColor: ShortcutTileColor = .grayBrown

  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: ContinueReadingIntent(),
      phrases: [
        "Continue reading in \(.applicationName)", "Open my article in \(.applicationName)",
        "Resume \(.applicationName)",
      ], shortTitle: "Continue reading", systemImageName: "book")
    AppShortcut(
      intent: FindReadingIntent(),
      phrases: [
        "Find something to read in \(.applicationName)",
        "Find me \(\.$time) of reading in \(.applicationName)",
        "What should I read in \(.applicationName)",
      ], shortTitle: "Find something to read", systemImageName: "clock")
    AppShortcut(
      intent: ListenIntent(),
      phrases: [
        "Read to me with \(.applicationName)", "Read my article aloud in \(.applicationName)",
        "Listen to \(.applicationName)",
      ], shortTitle: "Read aloud", systemImageName: "headphones")
    AppShortcut(
      intent: SaveArticleIntent(),
      phrases: [
        "Save an article to \(.applicationName)", "Save a link in \(.applicationName)",
      ], shortTitle: "Save article", systemImageName: "square.and.arrow.down")
  }
}
