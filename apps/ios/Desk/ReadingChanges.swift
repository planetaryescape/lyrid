import Foundation

extension AccountReader {
  func reconcile(_ id: UUID, refresh: Bool, bootstrap: AccountArticle? = nil) async throws {
    guard let owner, let library, let start = library.stories.first(where: { $0.id == id }),
      start.accountID == owner, var state = start.sync
    else { throw ReaderError.login }
    guard inFlight.insert(id).inserted else {
      anotherPass = true
      return
    }
    defer { inFlight.remove(id) }
    var updated = start
    let article = ["articleId": state.article]
    let scope = state.scope
    if refresh || state.unit != nil {
      var current = bootstrap
      if current == nil { current = try await query("readerBootstrap:get", scope) }
      guard let current else { throw ReaderError.gone }
      gone.remove(id)
      guard current.article?._id == state.article,
        current.unitIndex == state.unit, current.unitKey == state.unitKey
      else { throw ReaderError.changed }
      updated.feed = current.feed
      updated.margin = current.margin
      if !current.isBook && start.finished == state.finished {
        let finished = current.article?.finishedAt != nil
        if !finished && state.finished {
          updated.position = 0
          state.position = 0
          state.ignoreOldPlace = true
        }
        updated.finished = finished
        state.finished = finished
      }
    }
    if refresh || start.notes != state.notes || state.sendingNotes?.isEmpty == false
      || state.queuedReplies?.isEmpty == false
    {
      var rows: [AccountNote] = try await query("userNotes:listByArticle", scope)
      if let pending = state.queuedReplies, !pending.isEmpty {
        var flushed = false
        for item in pending {
          if !rows.contains(where: { $0.clientKey == item.id.uuidString }) {
            var args = scope
            args["selectedText"] = item.anchorText
            args["annotationId"] = item.annotationId
            args["content"] = NoteMarkup.html(item.words)
            args["contentPlain"] = NoteMarkup.plain(item.words)
            args["clientKey"] = item.id.uuidString
            let _: String = try await mutate("userNotes:create", args)
            flushed = true
          }
          state.queuedReplies?.removeAll { $0.id == item.id }
        }
        if state.queuedReplies?.isEmpty == true { state.queuedReplies = nil }
        if flushed { rows = try await query("userNotes:listByArticle", scope) }
      }
      if rows.isEmpty, !state.noteIDs.isEmpty || state.noteRows?.isEmpty == false {
        try await stillHeld(scope)
      }
      try await exchangeNotes(&updated, state: &state, rows: rows)
    }
    if refresh || state.sendingStroke != nil || start.marks != Set(state.marks.keys)
      || (start.ink ?? [:]) != (state.ink ?? [:])
    {
      let rows: [AccountMark] = try await query("highlights:listByArticle", scope)
      if rows.isEmpty, !state.marks.isEmpty || state.ink?.isEmpty == false {
        try await stillHeld(scope)
      }
      let removed = try await exchangeMarks(&updated, state: &state, rows: rows)
      try await exchangeInk(&updated, state: &state, rows: rows, removed: removed)
    }
    if refresh || (start.keptAnswers ?? [:]) != state.answers || state.threadsWaiting(start) {
      let rows: [AccountAnswer] = try await query("companionThreads:listByArticle", scope)
      if rows.isEmpty,
        !state.answerIDs.isEmpty || start.threads?.contains(where: { $0.remoteID != nil }) == true
      {
        try await stillHeld(scope)
      }
      let older = Set(state.answerIDs.values)
      try await exchangeAnswers(&updated, state: &state, rows: rows)
      try await exchangeThreads(&updated, state: &state, rows: rows, older: older)
    }
    if start.favorite != state.favorite {
      try await send(start.favorite ? "lovedArticles:love" : "lovedArticles:unlove", article)
    } else if refresh {
      updated.favorite = try await query("lovedArticles:isLoved", article)
    }
    state.favorite = updated.favorite
    if (start.saved ?? false) != state.saved {
      try await send(start.saved == true ? "savedArticles:save" : "savedArticles:unsave", article)
    } else if refresh {
      updated.saved = try await query("savedArticles:isSaved", article)
    }
    state.saved = updated.saved ?? false
    let collected = (start.readingTimes ?? [:]).values
    let samples = collected.filter { sample in
      guard let since = measuringSince[owner] else { return false }
      return sample.start >= since
    }.sorted { $0.start < $1.start }
    if !samples.isEmpty {
      for sample in samples {
        guard self.owner == owner else { throw ReaderError.login }
        guard let since = measuringSince[owner], sample.start >= since else { break }
        try await checkpoint(
          updated, state: &state, sample: sample, last: sample.id == samples.last?.id)
      }
    }
    if updated.position != state.position || updated.finished != state.finished {
      guard self.owner == owner else { throw ReaderError.login }
      try await checkpoint(updated, state: &state)
    }
    var prompts: ReflectionPrompts?
    if start.response != state.response {
      let found: Found<ReflectionPrompts> = try await query("reflections:getByArticle", article)
      prompts = found.value
      if let prompts {
        let words = WrittenWords.merged(
          start.response, since: state.response, with: prompts.userResponse)
        if WrittenWords.trim(words) != WrittenWords.trim(prompts.userResponse) {
          try await send(
            "reflections:saveResponse",
            ["reflectionId": prompts._id, "userResponse": words ?? ""])
        }
        updated.response = words
      }
      state.response = updated.response
    }
    if refresh || start.rating != state.rating || start.reflection != state.reflection
      || (start.impressions ?? []) != (state.impressions ?? [])
    {
      let remote: AccountImpression? = try await query("impressions:getByArticle", article)
      var fields: [String: Any] = article
      if start.rating == state.rating {
        updated.rating = remote?.rating
      } else {
        fields["rating"] = (start.rating as Any?) ?? NSNull()
      }
      updated.reflection = WrittenWords.merged(
        start.reflection, since: state.reflection, with: remote?.note)
      if WrittenWords.trim(updated.reflection) != WrittenWords.trim(remote?.note) {
        fields["note"] = updated.reflection ?? ""
      }
      if (start.impressions ?? []) == (state.impressions ?? []) {
        updated.impressions = remote?.tags
      } else {
        fields["tags"] = start.impressions ?? []
      }
      if fields.count > 1 { try await send("impressions:save", fields) }
      state.impressions = updated.impressions
      state.rating = updated.rating
      state.reflection = updated.reflection
    }
    if let pendingHides = state.hiddenRemarks, !pendingHides.isEmpty {
      for remarkID in pendingHides {
        do {
          try await send("annotations:markDismissed", ["annotationId": remarkID])
        } catch is Refusal {}
        state.hiddenRemarks?.removeAll { $0 == remarkID }
      }
      if state.hiddenRemarks?.isEmpty == true { state.hiddenRemarks = nil }
    }
    if refresh {
      let place: AccountPlace? = try await query(
        state.unit == nil ? "readingActivity:furthestPlace" : "readerBootstrap:progress", article)
      let remote = place?.location(unit: state.unit, count: start.paragraphs.count) ?? 0
      if !updated.finished && state.ignoreOldPlace != true {
        updated.position = max(remote, updated.position)
      }
      state.position = updated.position
      let remarks: [AccountRemark] = try await query("annotations:listByArticle", scope)
      updated.remarks = await Self.place(remarks, in: start)
      let written = Set(remarks.map(\.content))
      updated.pencil = updated.pencil?.filter { !written.contains($0.value) }
    }
    await library.waitUntilNotScrolling()
    guard self.owner == owner, !Task.isCancelled,
      let index = library.stories.firstIndex(where: { $0.id == id })
    else {
      return
    }
    let now = library.stories[index]
    updated.dictionaryLookups = now.dictionaryLookups
    updated.ink = PassageInk.merge(start.ink, now.ink, updated.ink)
    for i in Set(start.notes.keys).union(now.notes.keys).union(updated.notes.keys)
    where now.notes[i] != start.notes[i] && updated.notes[i] != start.notes[i] {
      state.notes[i] = start.notes[i]
    }
    updated.notes = merging(start.notes, now.notes, into: updated.notes)
    updated.marks.formUnion(now.marks.subtracting(start.marks))
    updated.marks.subtract(start.marks.subtracting(now.marks))
    if now.keptAnswers != start.keptAnswers {
      updated.keptAnswers = merging(
        start.keptAnswers ?? [:], now.keptAnswers ?? [:], into: updated.keptAnswers ?? [:])
    }
    if now.position != start.position { updated.position = now.position }
    if now.finished != start.finished { updated.finished = now.finished }
    if now.saved != start.saved { updated.saved = now.saved }
    if now.favorite != start.favorite { updated.favorite = now.favorite }
    updated.reflection = WrittenWords.continued(
      now.reflection, since: start.reflection, over: updated.reflection)
    if now.rating != start.rating { updated.rating = now.rating }
    if now.pencil != start.pencil { updated.pencil = now.pencil }
    if now.impressions != start.impressions { updated.impressions = now.impressions }
    updated.response = WrittenWords.continued(
      now.response, since: start.response, over: updated.response)
    let hidden = Set((start.remarks ?? []).map(\.id)).subtracting((now.remarks ?? []).map(\.id))
    let startedHidden = Set(start.sync?.hiddenRemarks ?? [])
    let addedHidden = (now.sync?.hiddenRemarks ?? []).filter { !startedHidden.contains($0) }
    if !addedHidden.isEmpty {
      var merged = state.hiddenRemarks ?? []
      for id in addedHidden where !merged.contains(id) { merged.append(id) }
      state.hiddenRemarks = merged
    }
    let allHidden = hidden.union(state.hiddenRemarks ?? [])
    updated.remarks?.removeAll { allHidden.contains($0.id) }
    let startedQueued = Set((start.sync?.queuedReplies ?? []).map(\.id))
    let nowQueued = now.sync?.queuedReplies ?? []
    let addedQueued = nowQueued.filter { !startedQueued.contains($0.id) }
    let removedQueued = startedQueued.subtracting(nowQueued.map(\.id))
    if !addedQueued.isEmpty || !removedQueued.isEmpty {
      var merged = (state.queuedReplies ?? []).filter { !removedQueued.contains($0.id) }
      for item in addedQueued where !merged.contains(where: { $0.id == item.id }) {
        merged.append(item)
      }
      state.queuedReplies = merged.isEmpty ? nil : merged
    }
    updated.argument = now.argument
    updated.topics = now.topics
    updated.prompts = prompts ?? now.prompts
    updated.drafts = now.drafts
    if now.sync?.noteRows != start.sync?.noteRows { state.noteRows = now.sync?.noteRows }
    updated.mergeThreads(from: start, now: now, state: &state)
    updated.pageSource = now.pageSource
    updated.readingTimes = now.readingTimes
    for sample in collected where updated.readingTimes?[sample.id] == sample {
      updated.readingTimes?[sample.id] = nil
    }
    updated.summary = now.summary
    updated.audioPosition = now.audioPosition
    updated.sync = state
    let finalStory = updated.holdingOnlyItsOwnWords()
    if finalStory != now {
      library.stories[index] = finalStory
      try await library.persistAside()
    }
    if updated.dictionaryLookups?.contains(where: { $0.localOnly != true }) == true {
      try await flushDefinitions(id)
    }
    if let latest = library.stories.first(where: { $0.id == id }), state.pending(latest) {
      queueSync()
    }
  }

  nonisolated private static func place(_ remarks: [AccountRemark], in story: Story) async
    -> [Annotation]
  { remarks.compactMap { $0.annotation(in: story) } }

  func stillHeld(_ scope: [String: Any]) async throws {
    let current: AccountArticle? = try await query("readerBootstrap:get", scope)
    guard current != nil else { throw ReaderError.gone }
  }

  private func merging(_ before: [Int: String], _ now: [Int: String], into remote: [Int: String])
    -> [Int: String]
  {
    var result = remote
    for key in Set(before.keys).union(now.keys) where before[key] != now[key] {
      result[key] = now[key]
    }
    return result
  }

  private func checkpoint(
    _ story: Story, state: inout ReaderSync, sample: ReadingTime? = nil, last: Bool = true
  )
    async throws
  {
    let finishing = last && story.finished && !state.finished
    if state.unit == nil && state.finished && !story.finished {
      state.ignoreOldPlace = true
      state.finished = false
      try await send("articles:restore", ["articleId": state.article])
      state.visit = UUID()
      state.started = Date()
    }
    let percent =
      finishing
      ? 100
      : min(
        story.finished || state.ignoreOldPlace == true ? 94 : 100,
        100.0 * Double(story.position) / Double(max(1, story.paragraphs.count)))
    var fields = state.scope
    fields["paragraphIndex"] = story.position
    if state.unit != nil {
      fields["unitKey"] = state.unitKey
      fields["scrollPercent"] = percent
      try await send("books:recordProgress", fields)
    } else {
      let now = sample?.end ?? Date()
      if !Calendar.current.isDate(state.started, inSameDayAs: now) {
        state.visit = UUID()
        state.started = now
      }
      let format = DateFormatter()
      format.locale = Locale(identifier: "en_US_POSIX")
      format.dateFormat = "yyyy-MM-dd"
      fields["visitId"] = (sample?.id ?? state.visit).uuidString.lowercased()
      fields["startedAt"] = floor((sample?.start ?? state.started).timeIntervalSince1970 * 1000)
      fields["updatedAt"] = floor(now.timeIntervalSince1970 * 1000)
      if let zone = sample?.timeZone ?? sample?.pageCredit?.timeZone {
        format.timeZone = TimeZone(identifier: zone)
      }
      if let credit = sample?.pageCredit {
        fields["pageCredit"] = credit.fields
      }
      fields["day"] = format.string(from: now)
      fields["maxScrollPercent"] = percent
      fields["activeTimeMs"] = sample?.active ?? 0
      fields["visibleTimeMs"] = sample?.visible ?? 0
      fields["timeSpentMs"] = sample?.visible ?? 0
      fields["annotationsOpened"] = [String]()
      fields["finished"] = finishing
      try await send("readingActivity:checkpoint", fields)
    }
    if last { state.finished = story.finished }
    state.position = story.position
  }

  nonisolated static func noteHTML(_ text: String) -> String {
    "<p>"
      + text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(
        of: "<", with: "&lt;"
      )
      .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\n", with: "<br>")
      + "</p>"
  }

  private func recordNote(_ index: Int, in story: Story, state: ReaderSync) throws {
    guard let library, owner == story.accountID,
      let i = library.stories.firstIndex(where: { $0.id == story.id })
    else { throw ReaderError.login }
    library.stories[i].sync?.noteIDs[index] = state.noteIDs[index]
    library.stories[i].sync?.notes[index] = state.notes[index]
    library.stories[i].sync?.sendingNotes = state.sendingNotes
    library.stories[i].sync?.noteKeys = state.noteKeys
    library.stories[i].sync?.noteTries = state.noteTries
    try library.persist()
  }

  private func exchangeNotes(_ story: inout Story, state: inout ReaderSync, rows: [AccountNote])
    async throws
  {
    var removed = Set<String>()
    let indices = Set(state.notes.keys).union(story.notes.keys).union(
      (state.sendingNotes ?? [:]).keys
    ).union((state.noteKeys ?? [:]).keys)
    for i in indices where story.paragraphs.indices.contains(i) {
      let attempted = state.sendingNotes?[i]
      let key = state.noteKeys?[i]
      if attempted != nil || key != nil {
        let tries = state.noteTries?[i] ?? [attempted].compactMap { $0 }
        if let accepted = rows.first(where: { row in
          if let key, row.clientKey == key.uuidString { return true }
          return row.selectedText == story.paragraphs[i] && row.contentPlain == attempted
            && row.content == attempted.map(Self.noteHTML)
        }) {
          state.noteIDs[i] = accepted._id
          state.notes[i] =
            tries.first { accepted.content == Self.noteHTML($0) } ?? attempted ?? tries.last
          state.settleNote(i)
        }
        state.sendingNotes?[i] = nil
        try recordNote(i, in: story, state: state)
      }
      let old = state.notes[i]
      let local = story.notes[i]
      let row = rows.first { $0._id == state.noteIDs[i] }
      if local == old {
        story.notes[i] = row?.contentPlain
        if row == nil { state.noteIDs[i] = nil }
        if local != nil { state.settleNote(i) }
        continue
      }
      if let local,
        let existing = rows.first(where: {
          $0.selectedText == story.paragraphs[i] && $0.contentPlain == local
            && $0.content == Self.noteHTML(local)
        })
      {
        state.noteIDs[i] = existing._id
        state.settleNote(i)
        continue
      }
      let unchanged =
        row != nil && row?.contentPlain == old && row?.content == old.map(Self.noteHTML)
      if let local {
        if state.sendingNotes == nil { state.sendingNotes = [:] }
        state.sendingNotes?[i] = local
        let updating = unchanged && row != nil
        let earlier = updating ? nil : state.noteKeys?[i]
        let tries = earlier == nil ? [] : state.noteTries?[i] ?? [attempted].compactMap { $0 }
        let sending = tries.filter { $0 != local } + [local]
        if !updating {
          state.noteKeys = (state.noteKeys ?? [:]).merging([i: earlier ?? UUID()]) { $1 }
          state.noteTries = (state.noteTries ?? [:]).merging([i: sending]) { $1 }
        }
        try recordNote(i, in: story, state: state)
        var args: [String: Any] = ["contentPlain": local, "content": Self.noteHTML(local)]
        if unchanged, let row {
          args["noteId"] = row._id
          try await send("userNotes:update", args)
        } else {
          args.merge(state.scope) { _, b in b }
          args["selectedText"] = story.paragraphs[i]
          state.noteIDs[i] = try await createNote(
            args, key: state.noteKeys?[i], again: earlier != nil, after: tries)
        }
      } else {
        if unchanged, let row {
          try await send("userNotes:remove", ["noteId": row._id])
          removed.insert(row._id)
        }
        state.noteIDs[i] = nil
      }
      state.notes[i] = local
      state.sendingNotes?[i] = nil
      state.settleNote(i)
      try recordNote(i, in: story, state: state)
    }
    state.notes = story.notes
    state.noteRows = rows.filter {
      !removed.contains($0._id) && !state.noteIDs.values.contains($0._id)
    }
  }

  private func createNote(_ args: [String: Any], key: UUID?, again: Bool, after tries: [String])
    async throws -> String
  {
    struct Body: Decodable { let content: String }
    var keyed = args
    if let key { keyed["clientKey"] = key.uuidString }
    let id: String = try await mutate("userNotes:create", keyed)
    guard again else { return id }
    let kept: Body? = try await query("userNotes:getBody", ["noteId": id])
    guard let kept, kept.content != args["content"] as? String else { return id }
    guard tries.contains(where: { kept.content == Self.noteHTML($0) }) else {
      return try await mutate("userNotes:create", args)
    }
    let words = args.filter { ["content", "contentPlain"].contains($0.key) }
    try await send("userNotes:update", words.merging(["noteId": id]) { word, _ in word })
    return id
  }

  func changeUnlisted(_ path: String, _ args: [String: Any]) async throws -> Bool {
    for _ in 0..<2 {
      do {
        try await send(path, args)
        return true
      } catch {
        guard error is Refusal || error as? ReaderError == .service else { throw error }
      }
    }
    return false
  }

  private func exchangeMarks(_ story: inout Story, state: inout ReaderSync, rows: [AccountMark])
    async throws -> Set<String>
  {
    var removed = Set<String>()
    let owned = Set(state.marks.values)
    for (i, id) in state.marks {
      let listed = rows.contains { $0._id == id }
      if !story.marks.contains(i) {
        if listed {
          try await send("highlights:remove", ["highlightId": id])
        } else if rows.count >= 500 {
          _ = try await changeUnlisted("highlights:remove", ["highlightId": id])
        }
        state.marks[i] = nil
      } else if !listed && rows.count < 500 {
        story.marks.remove(i)
        state.marks[i] = nil
      }
    }
    for (i, key) in state.markKeys ?? [:] where !story.marks.contains(i) {
      guard let late = rows.first(where: { $0.clientKey == key.uuidString }) else { continue }
      try await send("highlights:remove", ["highlightId": late._id])
      removed.insert(late._id)
      state.markKeys?[i] = nil
    }
    for i in story.marks where state.marks[i] == nil && story.paragraphs.indices.contains(i) {
      let text = story.paragraphs[i]
      let key = state.markKeys?[i]
      if let same = rows.first(where: { row in
        if let key, row.clientKey == key.uuidString { return true }
        return story.native(row.paragraphIndex) == i && row.text == text && row.kind == "highlight"
          && row.source != "reader"
          && !(state.ink ?? [:]).values.contains(where: { ink in ink.remote == row._id })
      }) {
        state.marks[i] = same._id
      } else {
        guard let library, owner == story.accountID,
          let place = library.stories.firstIndex(where: { $0.id == story.id })
        else { throw ReaderError.login }
        let key = key ?? UUID()
        state.markKeys = state.markKeys ?? [:]
        state.markKeys?[i] = key
        library.stories[place].sync?.markKeys = state.markKeys
        try library.persist()
        var args = state.scope
        args["kind"] = "highlight"
        args["text"] = text
        args["paragraphIndex"] = story.shared(i)
        args["clientKey"] = key.uuidString
        let created: String = try await mutate("highlights:create", args)
        state.marks[i] = created
      }
      state.markKeys?[i] = nil
    }
    state.otherMarks = Set(
      rows.compactMap { row in
        if owned.contains(row._id) || state.marks.values.contains(row._id) { return nil }
        return story.anchor(row.text, at: story.native(row.paragraphIndex))
      })
    return removed
  }

  private func exchangeAnswers(_ story: inout Story, state: inout ReaderSync, rows: [AccountAnswer])
    async throws
  {
    let answers = story.keptAnswers ?? [:]
    for i in Set(answers.keys).union(state.answers.keys) where story.paragraphs.indices.contains(i)
    {
      if answers[i] == state.answers[i] {
        if let id = state.answerIDs[i], !rows.contains(where: { $0._id == id }), rows.count < 200 {
          story.keptAnswers?[i] = nil
          state.answerIDs[i] = nil
        }
        continue
      }
      if let value = answers[i] {
        var args = state.scope
        let previous = rows.first { $0._id == state.answerIDs[i] }
        let extended = (previous?.turns.count ?? 0) > 1
        let suffix = extended ? "-" + (previous?._id ?? "") : ""
        let usual = (state.writer ?? story.id).uuidString + "-\(i)" + suffix
        var name = extended ? usual : previous?.answerId ?? usual
        while let taken = rows.first(where: {
          $0.answerId == name && $0._id != previous?._id && $0.turns.first?.content != value
        }) {
          name += "-" + taken._id
        }
        args["answerId"] = name
        args["mode"] = "ask"
        args["selection"] = story.paragraphs[i]
        args["paragraphIndex"] = story.shared(i)
        args["turns"] = [["role": "assistant", "content": value]]
        args["model"] = "Lyrid for iOS"
        let id: String = try await mutate("companionThreads:keep", args)
        state.answerIDs[i] = id
      } else if let id = state.answerIDs[i] {
        if rows.contains(where: { $0._id == id && $0.turns.count <= 1 }) {
          try await send("companionThreads:remove", ["threadId": id])
        }
        state.answerIDs[i] = nil
      }
    }
    state.answers = story.keptAnswers ?? [:]
  }
}
