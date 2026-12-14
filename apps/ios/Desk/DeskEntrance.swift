import Foundation
import OSLog
import Observation
import WidgetKit

@MainActor final class DeskEntrance {
  static let shared = DeskEntrance(library: .shared, player: .shared, door: .shared)

  private let library: Library
  private let player: Narrator
  private let door: DeskDoor
  private let preferences: UserDefaults
  private let spotlight: SpotlightShelf
  private let look: DeskLook
  private let reload: () -> Void
  private var pending: Task<Void, Never>?
  private var shown: DeskGlance?
  private var latest = 0
  private let log = Logger(subsystem: "xyz.planetaryescape.Marginalia", category: "entrance")

  init(
    library: Library, player: Narrator, door: DeskDoor, preferences: UserDefaults = .standard,
    spotlight: SpotlightShelf = SpotlightShelf(), look: DeskLook = .shared,
    reload: @escaping () -> Void = { WidgetCenter.shared.reloadAllTimelines() }
  ) {
    self.library = library
    self.player = player
    self.door = door
    self.preferences = preferences
    self.spotlight = spotlight
    self.look = look
    self.reload = reload
  }

  var settled: Bool {
    library.loadFailure == nil
      && library.activeAccount == preferences.string(forKey: "downloadOwner")
  }

  private var lastRead: String { preferences.string(forKey: "lastRead") ?? "" }

  func open() {
    player.progress = { [library] id, index in
      guard let i = library.stories.firstIndex(where: { $0.id == id }) else { return }
      library.stories[i].audioPosition = index
      library.save()
    }
    door.listen = { [weak self] id in try self?.listen(id) ?? .empty }
    watch()
    publish()
    dress()
  }

  func dress() {
    withObservationTracking {
      _ = look.theme
    } onChange: { [weak self] in
      Task { @MainActor in self?.dress() }
    }
    do { if try look.share() { reload() } } catch {
      log.error("Theme sharing failed: \(error.localizedDescription, privacy: .public)")
    }
  }

  enum Lookup {
    case found(Story)
    case locked
    case empty
  }

  func find(_ id: UUID?) -> Lookup {
    let wanted = id ?? UUID(uuidString: lastRead)
    let known = wanted.flatMap { wanted in library.stories.first { $0.id == wanted } }
    if id != nil { return known.map(Lookup.found) ?? (settled ? .empty : .locked) }
    if !settled, wanted != nil, known == nil { return .locked }
    let deck = DeskDeck(stories: library.stories, lastRead: lastRead)
    if let offer = deck.offers.first,
      let story = library.stories.first(where: { $0.id == offer.id })
    {
      return .found(story)
    }
    return settled ? .empty : .locked
  }

  func listen(_ id: UUID?) throws -> DeskDoor.Voice {
    if let current = player.story, id == nil || id == current.id {
      player.toggle()
      if let failure = player.failure { throw StoreError(errorDescription: failure) }
      return player.playing ? .reading(current.title) : .paused(current.title)
    }
    switch find(id) {
    case .locked: return .locked
    case .empty: return .empty
    case .found(let story):
      player.start(story, at: story.audioPosition)
      if let failure = player.failure { throw StoreError(errorDescription: failure) }
      return .reading(story.title)
    }
  }

  nonisolated static func glance(_ stories: [Story], lastRead: String) -> DeskGlance {
    let deck = DeskDeck(stories: stories, lastRead: lastRead)
    guard let offer = deck.offers.first, let story = stories.first(where: { $0.id == offer.id })
    else { return DeskGlance() }
    let share = story.position > 0 ? Double(story.position) / Double(story.paragraphs.count) : 0
    return DeskGlance(
      current: DeskGlance.Piece(
        id: story.id, title: String(story.title.prefix(160)),
        source: String(story.source.prefix(80)),
        minutes: offer.minutes, progress: (share * 50).rounded() / 50))
  }

  private func watch() {
    withObservationTracking {
      _ = library.stories
      _ = library.activeAccount
    } onChange: { [weak self] in
      Task { @MainActor in
        self?.watch()
        self?.publish()
      }
    }
  }

  func publish() {
    pending?.cancel()
    pending = Task { [weak self] in
      guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
      await self?.refresh()
    }
  }

  func refresh() async {
    guard settled else { return }
    latest += 1
    let turn = latest
    let stories = library.stories
    let lastRead = lastRead
    let glance = await Task.detached { Self.glance(stories, lastRead: lastRead) }.value
    guard settled, turn == latest, !Task.isCancelled else { return }
    if glance != shown {
      do {
        try glance.write()
        shown = glance
        reload()
      } catch { log.error("Widget glance failed: \(error.localizedDescription, privacy: .public)") }
    }
    do { try await spotlight.update(stories) } catch {
      log.error("Spotlight update failed: \(error.localizedDescription, privacy: .public)")
    }
  }
}
