import CryptoKit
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
    for thread in threads where thread.unsent {
      let parts = thread.split(after: thread.row(in: rows)?.turns.count ?? 0)
      guard parts.count > 1, let index = threads.firstIndex(where: { $0.id == thread.id }) else {
        continue
      }
      threads[index].turns = parts[0].turns
      threads.place(parts.dropFirst(), after: index)
    }
    var tried = Set<String>()
    while let index = threads.firstIndex(where: { $0.unsent && !tried.contains($0.id) }) {
      let thread = threads[index]
      let row = thread.row(in: rows)
      tried.insert(thread.id)
      threads[index].dirty = false
      threads[index].refused = nil
      do {
        let remote = try await write(thread, over: row, in: story)
        threads[index].remoteID = remote
        sent.insert(remote)
      } catch is Refusal where row != nil {
        threads[index].remoteID = row?._id
        threads[index].turns = []
        threads.place(thread.copied.split()[...], after: index)
      } catch {
        let stops: [ReaderError?] = [.login, .unreachable]
        if error is CancellationError || stops.contains(error as? ReaderError) { throw error }
        threads[index].refused = true
      }
    }
    let legacy = Set(state.answerIDs.values).union(older)
    for row in rows
    where !legacy.contains(row._id) && !dropped.contains(row._id) && !sent.contains(row._id) {
      let remote = row.thread(in: story)
      if let index = threads.firstIndex(where: { $0.remoteID == row._id || $0.id == remote.id }) {
        guard threads[index].localOnly != true, threads[index].refused != true,
          threads[index].turns.count <= remote.turns.count || threads[index].kept
        else { continue }
        let asked = threads[index].asked
        threads[index] = remote
        threads[index].asked = asked
      } else {
        threads.append(remote)
      }
    }
    if rows.count < 200 {
      let known = Set(rows.map(\.id)).union(sent)
      threads.removeAll { thread in
        thread.localOnly != true && thread.refused != true
          && thread.remoteID.map { !known.contains($0) } ?? false
      }
    }
    story.threads = threads.isEmpty ? nil : threads
  }

  private func write(_ thread: AnswerThread, over row: AccountAnswer?, in story: Story)
    async throws -> String
  {
    let turns = thread.turns.map(\.fields)
    let model = thread.model ?? (thread.onDevice ? "Marginalia for iOS" : nil)
    if let row, row.keptAt != nil {
      if row.turns.starts(with: thread.turns) { return row._id }
      guard thread.fitting == thread.turns.count else {
        throw Refusal(reason: "This conversation is too long to save in one piece.")
      }
      var args: [String: Any] = ["threadId": row._id, "turns": turns]
      if let model { args["model"] = model }
      try await send("companionThreads:updateTurns", args)
      return row._id
    }
    if row == nil, let note = thread.annotation {
      var copy = story.sync?.scope ?? [:]
      copy["type"] = note.type
      copy["fallacyName"] = note.fallacyName
      copy["selection"] = thread.selection
      copy["content"] = thread.turns.first?.content
      var args: [String: Any] = ["annotationId": note.id, "copy": copy]
      if let paragraph = thread.paragraph { args["paragraphIndex"] = story.shared(paragraph) }
      let id: String = try await mutate("companionThreads:keepAnnotation", args)
      if turns.count > 1 {
        try await send("companionThreads:updateTurns", ["threadId": id, "turns": turns])
      }
      return id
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

extension AnswerThread {
  private static let longest = (turns: 64, bytes: 256_000, question: 16_000)

  var unsent: Bool { localOnly != true && kept && (dirty || refused == true) }

  func row(in rows: [AccountAnswer]) -> AccountAnswer? {
    rows.first { remoteID == nil ? $0.answerId == id : $0._id == remoteID }
  }

  var fitting: Int {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    var bytes = 2
    let fits = turns.prefix(Self.longest.turns).prefix { turn in
      bytes += ((try? encoder.encode(turn).count) ?? 0) + 1
      return bytes <= Self.longest.bytes
    }
    guard fits.count < turns.count else { return turns.count }
    return fits.lastIndex(where: \.answers).map { $0 + 1 } ?? max(1, fits.count)
  }

  var copied: AnswerThread { branch(turns, from: turns[...]) }

  func split(after held: Int = 0) -> [AnswerThread] {
    let end = max(fitting, min(held, turns.count))
    guard end < turns.count else { return [self] }
    var first = self
    first.turns = Array(turns[..<end])
    var rest = turns[end...]
    var next = branch(Array(rest), from: rest.prefix(2))
    if rest.count > 1, let asked = rest.first, !asked.answers,
      asked.content.utf8.count <= Self.longest.question
    {
      rest = rest.dropFirst()
      next.question = asked.content
      next.turns = Array(rest)
    }
    return [first] + next.split()
  }

  private func branch(_ turns: [Turn], from seed: ArraySlice<Turn>) -> AnswerThread {
    let words = seed.map { $0.role + "\n" + $0.content }.joined(separator: "\n")
    let digest = SHA256.hash(data: Data(words.utf8)).prefix(8)
    var next = self
    next.id += "-" + digest.map { String(format: "%02x", $0) }.joined()
    next.remoteID = nil
    next.turns = turns
    next.dirty = true
    next.refused = nil
    return next
  }
}

extension [AnswerThread] {
  fileprivate mutating func place(_ parts: ArraySlice<AnswerThread>, after index: Int) {
    var last = index
    for part in parts {
      var part = part
      if let held = firstIndex(where: { $0.id == part.id }) {
        if self[held].turns.starts(with: part.turns) { continue }
        if part.turns.starts(with: self[held].turns) {
          self[held].turns = part.turns
          self[held].dirty = true
          continue
        }
        part = part.copied
        if contains(where: { $0.id == part.id }) { continue }
      }
      last += 1
      insert(part, at: last)
    }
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
