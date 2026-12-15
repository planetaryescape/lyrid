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
    base.writer = base.writer ?? id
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
    next.drafts = joining(shown.drafts)
    if shown.audioPosition != 0 { next.audioPosition = shown.audioPosition }
    if paragraphs == shown.paragraphs {
      next.pencil = (pencil ?? [:]).merging(shown.pencil ?? [:]) { _, new in new }
      if next.pencil?.isEmpty == true { next.pencil = nil }
      let known = Set((base.ink ?? [:]).values.compactMap(\.remote)).union(base.marks.values)
      for (index, remote) in seen.marks
      where shown.marks.contains(index) && base.marks[index] == nil && !known.contains(remote)
        && ink?.values.contains(where: { $0.remote == nil && $0.covers(index, of: self) }) != true
      {
        next.marks.insert(index)
        base.marks[index] = remote
      }
      for (index, remote) in seen.answerIDs
      where shown.keptAnswers?[index] == seen.answers[index] && keptAnswers?[index] == nil
        && base.answerIDs[index] == nil
        && threads?.contains(where: { $0.remoteID == remote }) != true
      {
        next.keptAnswers = next.keptAnswers ?? [:]
        next.keptAnswers?[index] = seen.answers[index]
        base.answers[index] = seen.answers[index]
        base.answerIDs[index] = remote
      }
      for (id, stroke) in shown.ink ?? [:] {
        guard let remote = stroke.remote, !known.contains(remote),
          !(marks.contains(stroke.paragraph) && base.marks[stroke.paragraph] == nil
            && stroke.covers(stroke.paragraph, of: self)),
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
        all[match].asked = held.asked ?? thread.asked
        thread.asked = all[match].asked
        if held.turns.starts(with: thread.turns) { continue }
        if thread.turns.starts(with: held.turns) {
          let unsent = held.dirty || (held.kept && !thread.onAccount)
          thread.id = held.id
          thread.remoteID = held.remoteID ?? thread.remoteID
          thread.kept = held.kept || thread.kept
          thread.dirty = unsent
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

extension PassageInk {
  fileprivate func covers(_ index: Int, of story: Story) -> Bool {
    pieces == nil && paragraph == index && kind == "highlight" && !imported
      && story.paragraphs.indices.contains(index) && text == story.paragraphs[index]
  }
}

extension Story {
  var holdsUnsentWords: Bool {
    let base = sync ?? ReaderSync(article: "")
    return dictionaryLookups?.isEmpty == false || base.sendingNotes?.isEmpty == false
      || base.sendingStroke != nil || notes != base.notes
      || (ink ?? [:]) != (base.ink ?? [:]) || marks != Set(base.marks.keys)
      || (keptAnswers ?? [:]) != base.answers || reflection != base.reflection
      || response != base.response || base.threadsWaiting(self)
      || threads?.contains { !$0.onAccount } == true || drafts?.isEmpty == false
  }
}

extension Library {
  func delete(_ id: UUID) {
    guard let index = stories.firstIndex(where: { $0.id == id }) else { return }
    let story = stories.remove(at: index)
    let shelf = story.shelf
    if let shelf, let there = twins.firstIndex(where: { $0.shelf == shelf && $0.holdsUnsentWords })
    {
      stories.append(twins.remove(at: there))
      message =
        "This article has another copy here with notes that haven’t reached your account. Marginalia kept that copy so you can read them."
    } else {
      onDelete?(story)
    }
    save()
  }

  func swapTwin(of id: UUID) {
    guard let here = stories.firstIndex(where: { $0.id == id }), let shelf = stories[here].shelf,
      let there = twins.firstIndex(where: { $0.shelf == shelf })
    else { return }
    var shown = stories[here]
    let stored = twins[there]
    stories[here] = stored.following(shown)
    shown.id = stored.id
    shown.threads = shown.threads?.filter(\.onAccount).map { thread in
      var thread = thread
      thread.asked = nil
      return thread
    }
    shown.drafts = nil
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
        refusals[id] = nil
        guard self.owner == owner else { return issue }
        guard free(id), let now = library.stories.first(where: { $0.id == id }),
          now.sync?.pending(now) == false
        else { continue }
        library.swapTwin(of: id)
        try await reconcile(id, refresh: true)
        guard self.owner == owner else { return issue }
        library.dropTwin(of: id)
        refusals[id] = nil
        try library.persist()
        if library.twins.contains(where: { $0.shelf == shelf }) { anotherPass = true }
      } catch {
        if error as? ReaderError == .gone {
          gone.formUnion(library.twins.filter { $0.shelf == shelf }.map(\.id) + [id])
        }
        var apart = [.gone, .changed].contains(error as? ReaderError)
        if !apart { apart = await refused(id, error, on: shelf) }
        guard self.owner == owner else { return issue }
        if apart {
          library.partTwins(of: id)
          library.save()
        }
        issue = error.plain
      }
    }
    return issue
  }

  private func refused(_ id: UUID, _ error: Error, on shelf: [String]) async -> Bool {
    guard error is Refusal || error as? ReaderError == .service,
      library?.twins.contains(where: { $0.shelf == shelf && $0.holdsUnsentWords }) == true,
      let scope = library?.stories.first(where: { $0.id == id })?.sync?.scope,
      (try? await stillHeld(scope)) != nil
    else { return false }
    refusals[id, default: 0] += 1
    return refusals[id, default: 0] >= 3
  }

  private func free(_ id: UUID) -> Bool {
    !inFlight.contains(id) && library?.reading.contains(id) != true
  }
}
