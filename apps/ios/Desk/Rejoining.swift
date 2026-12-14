import Foundation

extension Story {
  var shelf: [String]? {
    guard let accountID, let remoteID else { return nil }
    return [accountID, remoteID, sync?.unitKey ?? ""]
  }

  func following(_ shown: Story) -> Story {
    var next = self
    next.id = shown.id
    guard let seen = shown.sync else { return next }
    var base =
      sync ?? ReaderSync(article: seen.article, unit: seen.unit, unitKey: seen.unitKey)
    if seen.finished != base.finished || seen.ignoreOldPlace == true {
      next.finished = shown.finished
      next.position = shown.position
      base.finished = seen.finished
      base.ignoreOldPlace = seen.ignoreOldPlace
    } else {
      next.position = max(position, shown.position)
    }
    if seen.favorite != base.favorite {
      next.favorite = shown.favorite
      base.favorite = seen.favorite
    }
    if seen.saved != base.saved {
      next.saved = shown.saved
      base.saved = seen.saved
    }
    if seen.rating != base.rating {
      next.rating = shown.rating
      base.rating = seen.rating
    }
    if seen.impressions ?? [] != base.impressions ?? [] {
      next.impressions = shown.impressions
      base.impressions = seen.impressions
    }
    next.response = WrittenWords.merged(response, since: base.response, with: shown.response)
    base.response = shown.response
    next.position = min(next.position, max(0, paragraphs.count - 1))
    next.sync = base
    if shown.audioPosition != 0 { next.audioPosition = shown.audioPosition }
    if paragraphs == shown.paragraphs {
      next.pencil = (pencil ?? [:]).merging(shown.pencil ?? [:]) { _, new in new }
      if next.pencil?.isEmpty == true { next.pencil = nil }
    }
    next.keepOnDevice(shown.threads ?? [])
    return next
  }

  private mutating func keepOnDevice(_ shown: [AnswerThread]) {
    var all = threads ?? []
    for var thread in shown where !thread.onAccount {
      let match = all.firstIndex {
        $0.id == thread.id || ($0.remoteID != nil && $0.remoteID == thread.remoteID)
      }
      if let match {
        let held = all[match]
        if held.turns.starts(with: thread.turns) { continue }
        if thread.turns.starts(with: held.turns) {
          thread.id = held.id
          thread.remoteID = held.remoteID ?? thread.remoteID
          thread.kept = held.kept || thread.kept
          thread.dirty = held.dirty
          thread.paragraph = held.paragraph
          all[match] = thread
          continue
        }
        let kept = thread.kept
        thread = thread.copied
        thread.dirty = kept
        if all.contains(where: { $0.id == thread.id }) { continue }
      }
      thread.paragraph = thread.paragraph.flatMap { anchor(thread.selection, at: $0) }
      all.append(thread)
    }
    threads = all.isEmpty ? nil : all
  }
}

extension AnswerThread {
  fileprivate var onAccount: Bool { remoteID != nil && kept && refused != true }
}

extension Library {
  func swapTwin(of id: UUID) {
    guard let here = stories.firstIndex(where: { $0.id == id }), let shelf = stories[here].shelf,
      let there = twins.firstIndex(where: { $0.shelf == shelf })
    else { return }
    var shown = stories[here]
    let stored = twins[there]
    stories[here] = stored.following(shown)
    shown.id = stored.id
    shown.threads = shown.threads?.filter(\.onAccount)
    twins[there] = shown
  }

  func dropTwin(of id: UUID) {
    guard let shelf = stories.first(where: { $0.id == id })?.shelf,
      let index = twins.firstIndex(where: { $0.shelf == shelf })
    else { return }
    twins.remove(at: index)
  }

  func partTwins(of id: UUID) {
    guard let shelf = stories.first(where: { $0.id == id })?.shelf else { return }
    stories += twins.filter { $0.shelf == shelf }
    twins.removeAll { $0.shelf == shelf }
  }
}

extension AccountReader {
  func rejoin() async -> String? {
    guard let owner, let library else { return nil }
    var issue: String?
    let shelves = Set(library.twins.compactMap(\.shelf))
    for story in library.stories where story.accountID == owner && story.sync != nil {
      guard let shelf = story.shelf, shelves.contains(shelf) else { continue }
      let id = story.id
      guard self.owner == owner, !Task.isCancelled else { return issue }
      guard free(id) else { continue }
      do {
        try await reconcile(id, refresh: true)
        guard self.owner == owner else { return issue }
        guard free(id), let now = library.stories.first(where: { $0.id == id }),
          now.sync?.pending(now) == false
        else { continue }
        library.swapTwin(of: id)
        try await reconcile(id, refresh: true)
        guard self.owner == owner else { return issue }
        library.dropTwin(of: id)
        try library.persist()
        if library.twins.contains(where: { $0.shelf == shelf }) { anotherPass = true }
      } catch {
        if [.gone, .changed].contains(error as? ReaderError) {
          library.partTwins(of: id)
          library.save()
        }
        issue = error.plain
      }
    }
    return issue
  }

  private func free(_ id: UUID) -> Bool {
    !inFlight.contains(id) && library?.reading.contains(id) != true
  }
}
