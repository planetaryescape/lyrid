import AppIntents
import CoreSpotlight
import Foundation
import UniformTypeIdentifiers

struct StoryEntity: AppEntity, IndexedEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Article"
  static let defaultQuery = StoryQuery()

  let id: UUID
  let title: String
  let source: String
  let minutes: Int?
  let author: String?
  let contentURL: URL?
  let remoteID: String?
  let textContent: String
  let contentDescriptionText: String

  init?(_ article: LyridArticle) {
    guard let id = UUID(uuidString: article.id) else { return nil }
    self.id = id
    title = article.title
    source = article.source
    minutes = article.minutes
    let trimmedAuthor = article.author?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    author = trimmedAuthor.isEmpty ? nil : trimmedAuthor
    if let raw = article.url, let url = URL(string: raw),
      ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    {
      contentURL = url
    } else {
      contentURL = nil
    }
    remoteID = article.remoteID
    textContent = article.searchableText
    contentDescriptionText = article.contentDescription
  }

  init(locked id: UUID) {
    self.id = id
    title = "Locked article"
    source = "Open Lyrid to unlock it"
    minutes = nil
    author = nil
    contentURL = nil
    remoteID = nil
    textContent = ""
    contentDescriptionText = "Open Lyrid to unlock it"
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(title)",
      subtitle: "\(minutes.map { "\(source) · \($0) min" } ?? source)")
  }

  var attributeSet: CSSearchableItemAttributeSet {
    let details = CSSearchableItemAttributeSet(contentType: .text)
    details.title = title
    details.displayName = title
    if let author { details.authorNames = [author] }
    details.contentDescription = contentDescriptionText
    details.textContent = textContent
    details.contentURL = contentURL
    return details
  }

  var linkTarget: String {
    remoteID.map { Self.split($0).article } ?? id.uuidString
  }

  var linkUnit: Int? {
    remoteID.flatMap { Self.split($0).unit }
  }

  static func split(_ remoteID: String) -> (article: String, unit: Int?) {
    guard let range = remoteID.range(of: "?unit=") else { return (remoteID, nil) }
    return (String(remoteID[..<range.lowerBound]), Int(remoteID[range.upperBound...]))
  }

  var openURL: URL? {
    var parts = URLComponents()
    parts.scheme = "lyrid-effect"
    parts.host = "article"
    parts.path = "/" + linkTarget
    if let unit = linkUnit {
      parts.queryItems = [URLQueryItem(name: "unit", value: String(unit))]
    }
    return parts.url
  }

  var listenURL: URL? {
    var parts = URLComponents()
    parts.scheme = "lyrid-effect"
    parts.host = "listen"
    parts.path = "/" + linkTarget
    return parts.url
  }
}

struct StoryQuery: EntityStringQuery {
  func entities(for ids: [UUID]) async throws -> [StoryEntity] {
    let found = Dictionary(
      LyridStoryIndex.load().compactMap { article -> (UUID, StoryEntity)? in
        guard let entity = StoryEntity(article) else { return nil }
        return (entity.id, entity)
      },
      uniquingKeysWith: { first, _ in first })
    return ids.compactMap { found[$0] }
  }

  func entities(matching term: String) async throws -> [StoryEntity] {
    LyridStoryIndex.load().compactMap { StoryEntity($0) }.filter {
      $0.title.localizedStandardContains(term) || $0.source.localizedStandardContains(term)
    }.prefix(40).map { $0 }
  }

  func suggestedEntities() async throws -> [StoryEntity] {
    LyridStoryIndex.load().filter { $0.finished != true }.compactMap { StoryEntity($0) }
      .prefix(40).map { $0 }
  }
}

enum ReadingTimeChoice: String, AppEnum {
  case five, ten, twenty, open

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Reading time"
  static let caseDisplayRepresentations: [ReadingTimeChoice: DisplayRepresentation] = [
    .five: "5 minutes", .ten: "10 minutes", .twenty: "20 minutes",
    .open: "30 minutes or more",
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

enum LyridIntentError: Error, CustomLocalizedStringResourceConvertible {
  case invalidLink
  case listenNeedsAccount

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .invalidLink: "That link cannot be saved. Use a web address."
    case .listenNeedsAccount:
      "Listening needs an article saved to your account."
    }
  }
}

private enum ShortcutRoute {
  static func accept(_ url: URL?) {
    guard let url else { return }
    LyridEntrypoints.acceptShortcut(url.absoluteString)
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
    var parts = URLComponents()
    parts.scheme = "lyrid-effect"
    parts.host = "desk"
    parts.queryItems = [URLQueryItem(name: "minutes", value: String(time.minutes))]
    ShortcutRoute.accept(parts.url)
    return .result()
  }
}

struct OpenDeskIntent: AppIntent {
  static let title: LocalizedStringResource = "Open reading desk"
  static let description = IntentDescription("Opens Lyrid Effect at the desk.", categoryName: "Read")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor func perform() async throws -> some IntentResult {
    ShortcutRoute.accept(URL(string: "lyrid-effect://desk"))
    return .result()
  }
}

struct ContinueReadingIntent: AppIntent {
  static let title: LocalizedStringResource = "Continue reading"
  static let description = IntentDescription(
    "Opens the article you were reading, at your place.", categoryName: "Read")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor func perform() async throws -> some IntentResult {
    ShortcutRoute.accept(URL(string: "lyrid-effect://resume"))
    return .result()
  }
}

struct OpenArticleIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open article"
  static let description = IntentDescription(
    "Opens an article saved on this device.", categoryName: "Read")

  @Parameter(title: "Article") var target: StoryEntity

  @MainActor func perform() async throws -> some IntentResult {
    ShortcutRoute.accept(target.openURL)
    return .result()
  }
}

struct ListenIntent: AppIntent {
  static let title: LocalizedStringResource = "Read aloud"
  static let description = IntentDescription(
    "Opens Lyrid Effect at your current article to read it aloud.", categoryName: "Listen")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @MainActor func perform() async throws -> some IntentResult {
    ShortcutRoute.accept(URL(string: "lyrid-effect://listen"))
    return .result()
  }
}

struct ListenToArticleIntent: AppIntent {
  static let title: LocalizedStringResource = "Listen to article"
  static let description = IntentDescription(
    "Opens Lyrid Effect listening for an article saved to your account.", categoryName: "Listen")
  static let supportedModes: IntentModes = .foreground(.immediate)

  @Parameter(title: "Article") var article: StoryEntity

  static var parameterSummary: some ParameterSummary { Summary("Listen to \(\.$article)") }

  @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
    guard article.remoteID != nil, let url = article.listenURL else {
      throw LyridIntentError.listenNeedsAccount
    }
    ShortcutRoute.accept(url)
    return .result(dialog: "Opening Lyrid to listen.")
  }
}

struct SaveArticleIntent: AppIntent {
  static let title: LocalizedStringResource = "Save article"
  static let description = IntentDescription(
    "Saves a web article to your Lyrid account so you can read it offline.", categoryName: "Save")
  static let supportedModes: IntentModes = .background

  @Parameter(title: "Link", requestValueDialog: "Which link do you want to save?") var link: URL

  static var parameterSummary: some ParameterSummary { Summary("Save \(\.$link) to Lyrid") }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let article = EffectShareValidation.articleURL(link.absoluteString) else {
      throw LyridIntentError.invalidLink
    }
    var snapshot = EffectShareAccount.current()
    if snapshot == nil {
      snapshot = await EffectShareRecovery.resolve()
    }
    guard let snapshot else {
      return .result(dialog: "Open Lyrid Effect and sign in to save this link.")
    }
    let outbox = EffectShareOutbox.shared
    let item: ShareOutboxItem
    do {
      item = try outbox.enqueueLink(
        url: article.absoluteString, title: nil, accountKey: snapshot.accountKey)
    } catch {
      return .result(dialog: "Lyrid could not save this article.")
    }
    let report = await EffectShareDelivery(outbox: outbox).attempt(item, snapshot: snapshot)
    switch report.outcome {
    case .saved:
      let title = item.title ?? article.host() ?? "this article"
      return .result(dialog: "Saved “\(title)”.")
    case .importing:
      return .result(dialog: "Saved. Preparing it for reading.")
    case .queued:
      return .result(dialog: "Saved. The text downloads the next time you open Lyrid Effect.")
    case .rejected:
      return .result(dialog: "Lyrid could not save this article.")
    }
  }
}

struct LyridShortcuts: AppShortcutsProvider {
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
