import Foundation

extension AccountReader {
  func exchangeThreads(
    _ story: inout Story, state: inout ReaderSync, rows: [AccountAnswer], older: Set<String> = []
  ) async throws {
    let dropped = Set(state.droppedThreads ?? [])
    for id in dropped where rows.contains(where: { $0._id == id }) {
      try await send("companionThreads:remove", ["threadId": id])
    }
    state.droppedThreads = nil
    var threads = story.threads ?? []
    var sent = Set<String>()
    var apart = [AnswerThread]()
    for index in threads.indices where threads[index].kept && threads[index].dirty {
      let row = rows.first { $0._id == threads[index].remoteID }
      do {
        threads[index].remoteID = try await write(threads[index], over: row, in: story)
        if let id = threads[index].remoteID { sent.insert(id) }
      } catch is Refusal where row != nil {
        var copy = threads[index]
        copy.id += "-\(copy.turns.count)"
        copy.remoteID = nil
        copy.remoteID = try await write(copy, over: nil, in: story)
        copy.dirty = false
        if let id = copy.remoteID { sent.insert(id) }
        apart.append(copy)
        threads[index].turns = []
      }
      threads[index].dirty = false
    }
    threads += apart.filter { copy in !threads.contains { $0.id == copy.id } }
    let legacy = Set(state.answerIDs.values).union(older)
    for row in rows
    where !legacy.contains(row._id) && !dropped.contains(row._id) && !sent.contains(row._id) {
      let remote = row.thread(in: story)
      if let index = threads.firstIndex(where: { $0.remoteID == row._id || $0.id == remote.id }) {
        guard threads[index].turns.count <= remote.turns.count || threads[index].kept else {
          continue
        }
        threads[index] = remote
      } else {
        threads.append(remote)
      }
    }
    if rows.count < 200 {
      let known = Set(rows.map(\.id)).union(sent)
      threads.removeAll { thread in thread.remoteID.map { !known.contains($0) } ?? false }
    }
    story.threads = threads.isEmpty ? nil : threads
  }

  private func write(_ thread: AnswerThread, over row: AccountAnswer?, in story: Story)
    async throws -> String
  {
    let turns = thread.turns.map(\.fields)
    let model = thread.model ?? (thread.onDevice ? "Marginalia for iOS" : nil)
    if let row, row.keptAt != nil {
      var args: [String: Any] = ["threadId": row._id, "turns": turns]
      if let model { args["model"] = model }
      try await send("companionThreads:updateTurns", args)
      return row._id
    }
    var args = story.sync?.scope ?? [:]
    args["answerId"] = thread.id
    if let row { args["legacyId"] = row._id }
    args["mode"] = thread.mode.rawValue
    args["selection"] = thread.selection
    if let question = thread.question { args["question"] = question }
    if let paragraph = thread.paragraph { args["paragraphIndex"] = story.shared(paragraph) }
    if let end = thread.paragraphEnd { args["paragraphEnd"] = story.shared(end) }
    if thread.inSummary == true { args["summaryDefinition"] = true }
    if let model { args["model"] = model }
    args["turns"] = turns
    return try await mutate("companionThreads:keep", args)
  }
}

extension AccountAnswer: Identifiable {
  var id: String { _id }
}

extension Story {
  mutating func mergeThreads(from start: Story, now: Story, state: inout ReaderSync) {
    let before = Dictionary(uniqueKeysWithValues: (start.threads ?? []).map { ($0.id, $0) })
    let current = Dictionary(uniqueKeysWithValues: (now.threads ?? []).map { ($0.id, $0) })
    let late = Set(now.sync?.droppedThreads ?? []).subtracting(start.sync?.droppedThreads ?? [])
    var gone = late
    var merged = [AnswerThread]()
    for var thread in threads ?? [] {
      if before[thread.id] != nil && current[thread.id] == nil {
        if let remote = thread.remoteID { gone.insert(remote) }
        continue
      }
      if let latest = current[thread.id], latest != before[thread.id] {
        let remote = thread.remoteID
        thread = latest
        thread.remoteID = latest.remoteID ?? remote
      }
      merged.append(thread)
    }
    let held = Set(merged.map(\.id))
    merged += (now.threads ?? []).filter { before[$0.id] == nil && !held.contains($0.id) }
    threads = merged.isEmpty ? nil : merged
    state.droppedThreads = gone.isEmpty ? nil : gone.sorted()
  }
}
