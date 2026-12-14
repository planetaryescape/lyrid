import Foundation

extension Story {
  var shelf: [String]? {
    guard parted != true, let accountID, let remoteID else { return nil }
    return [accountID, remoteID, sync?.unitKey ?? ""]
  }

  func following(_ shown: Story) -> Story {
    var next = self
    next.id = shown.id
    guard let seen = shown.sync else { return next }
    var base =
      sync ?? ReaderSync(article: seen.article, unit: seen.unit, unitKey: seen.unitKey)
    let finished = (seen.unit == nil || seen.finished) && seen.finished != base.finished
    if finished || seen.ignoreOldPlace == true {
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
    if seen.response != nil {
      next.response = WrittenWords.merged(response, since: base.response, with: shown.response)
      base.response = shown.response
    }
    next.reflection = WrittenWords.merged(
      reflection, since: base.reflection, with: shown.reflection)
    base.reflection = shown.reflection
    let own = seen.noteIDs.compactMap { index, id -> AccountNote? in
      guard let words = shown.notes[index], shown.paragraphs.indices.contains(index) else {
        return nil
      }
      return AccountNote(
        _id: id, selectedText: shown.paragraphs[index], contentPlain: words,
        content: AccountReader.noteHTML(words))
    }
    let mine = Set(base.noteIDs.values)
    base.noteRows = ((seen.noteRows ?? []) + own).filter { !mine.contains($0._id) }
    next.position = min(next.position, max(0, paragraphs.count - 1))
    if shown.audioPosition != 0 { next.audioPosition = shown.audioPosition }
    if paragraphs == shown.paragraphs {
      next.pencil = (pencil ?? [:]).merging(shown.pencil ?? [:]) { _, new in new }
      if next.pencil?.isEmpty == true { next.pencil = nil }
      let known = Set((base.ink ?? [:]).values.compactMap(\.remote)).union(base.marks.values)
      for (id, stroke) in shown.ink ?? [:] {
        guard let remote = stroke.remote, !known.contains(remote),
          ink?.values.contains(where: {
            $0.remote == nil && $0.paragraph == stroke.paragraph && $0.offset == stroke.offset
              && $0.text == stroke.text && $0.kind == stroke.kind
          }) != true
        else { continue }
        next.ink = next.ink ?? [:]
        base.ink = base.ink ?? [:]
        next.ink?[id] = stroke
        base.ink?[id] = stroke
      }
    }
    next.sync = base
    next.keepThreads(shown.threads ?? [])
    return next
  }

  private mutating func keepThreads(_ shown: [AnswerThread]) {
    var all = threads ?? []
    let settled = Set(
      (sync?.droppedThreads ?? []) + (sync.map { Array($0.answerIDs.values) } ?? []))
    for var thread in shown {
      if thread.onAccount, thread.remoteID.map(settled.contains) == true { continue }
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
        if thread.onAccount { continue }
        let kept = thread.kept
        thread = thread.copied
        thread.dirty = kept
        if all.contains(where: { $0.id == thread.id }) { continue }
      }
      if let start = thread.paragraph {
        let place = anchor(thread.selection, at: start)
        let length = thread.paragraphEnd.map { $0 - start }
        thread.paragraph = place
        thread.paragraphEnd = place.flatMap { place in
          length.map { min(place + $0, paragraphs.count - 1) }
        }
      }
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
    guard let here = stories.firstIndex(where: { $0.id == id }), let shelf = stories[here].shelf
    else { return }
    stories[here].parted = true
    for var twin in twins where twin.shelf == shelf {
      twin.parted = true
      stories.append(twin)
    }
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
      guard free(id), library.stories.contains(where: { $0.id == id }) else { continue }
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
