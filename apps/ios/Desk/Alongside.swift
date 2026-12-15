import Foundation
import Observation

struct ReadingSections {
  let starts: [Int]
  let ends: [Int]
  let length: Int

  init(_ text: String) {
    let units = Array(text.utf16)
    let limit = 12
    let most = 120_000
    let size = min(most, max(3000, Int((Double(units.count) / Double(limit)).rounded(.up))))
    let newline = UInt16(10)
    let stop = UInt16(46)
    let space = UInt16(32)
    var starts = [Int]()
    var ends = [Int]()
    var start = 0
    while start < units.count {
      var end = min(units.count, start + size)
      if starts.count >= limit - 1 && units.count - start <= most {
        end = units.count
      } else if end < units.count {
        let floor = start + Int(Double(size) * 0.7)
        let cut = (floor..<end).last { index in
          units[index] == newline
            || units[index] == stop && index + 1 < end && units[index + 1] == space
        }
        if let cut, cut > floor { end = cut + 1 }
      }
      starts.append(start)
      ends.append(end)
      start = end
    }
    self.starts = starts
    self.ends = ends
    length = units.count
  }

  func queued(at progress: Double) -> Int? {
    guard starts.count > 1, length > 0 else { return nil }
    let place = min(max(progress, 0), 1) * Double(length)
    guard let current = starts.lastIndex(where: { Double($0) <= place }), current < starts.count - 1
    else { return nil }
    let through =
      (place - Double(starts[current])) / Double(max(1, ends[current] - starts[current]))
    return through >= 0.4 ? current : nil
  }
}

@MainActor @Observable final class Alongside {
  private(set) var writing = false
  private(set) var adding = false
  private(set) var problem: String?
  private(set) var notice: String?
  var telling: Bool { problem != nil || notice != nil || adding || writing }
  @ObservationIgnored private var asked = Set<Int>()
  @ObservationIgnored private var sections: ReadingSections?
  nonisolated static let pause = Duration.seconds(8)

  func open(_ story: Story, account: AccountReader) async {
    guard let sync = story.sync, sync.unit == nil, account.owner == story.accountID,
      let margin = story.margin
    else { return }
    if margin.unwritten, account.canPrepare(story) {
      let _: Acknowledgement? = try? await account.mutate(
        "articles:annotateAhead", ["articleIds": [sync.article]])
    }
    if (margin.unwritten && account.canPrepare(story)) || margin.waiting {
      await settle(story.id, account: account)
    }
  }

  func settle(_ id: UUID, account: AccountReader) async {
    writing = true
    defer { writing = false }
    for _ in 0..<45 {
      guard (try? await Task.sleep(for: Self.pause)) != nil else { return }
      try? await account.reconcile(id, refresh: true)
      guard let story = account.library?.stories.first(where: { $0.id == id }),
        story.margin?.waiting == true
      else {
        await account.enrich(id)
        return
      }
    }
  }

  func reached(_ index: Int, in story: Story, account: AccountReader) async {
    guard let sync = story.sync, sync.unit == nil, story.margin?.status == "annotated",
      account.canPrepare(story), !writing
    else { return }
    let sections = sections ?? ReadingSections(story.paragraphs.joined(separator: "\n\n"))
    self.sections = sections
    let before = story.paragraphs.prefix(max(0, index)).reduce(0) { $0 + $1.utf16.count + 2 }
    guard let current = sections.queued(at: Double(before) / Double(max(1, sections.length))),
      asked.insert(current).inserted
    else { return }
    let status: String? = try? await account.mutate(
      "alongside:requestAhead", ["articleId": sync.article, "currentSection": current])
    guard status == "scheduled" || status == "running" else {
      if status == nil { asked.remove(current) }
      return
    }
    writing = true
    defer { writing = false }
    for _ in 0..<30 {
      guard (try? await Task.sleep(for: Self.pause)) != nil else { return }
      let busy: [Int]? = try? await account.query(
        "alongside:workingSections", ["articleId": sync.article])
      guard let busy else { continue }
      if busy.isEmpty { break }
    }
    try? await account.reconcile(story.id, refresh: true)
  }

  func settled() {
    problem = nil
    notice = nil
  }

  func more(_ story: Story, at index: Int = 0, account: AccountReader) async {
    guard let sync = story.sync, !writing else { return }
    var asked = sync.scope
    asked["progress"] = story.share(before: index)
    settled()
    writing = true
    adding = true
    defer {
      writing = false
      adding = false
    }
    do {
      let added: Int = try await account.invoke("action", "actions/moreNotes:add", asked)
      if added > 0 {
        try? await account.reconcile(story.id, refresh: true)
        await account.enrich(story.id)
      }
      notice =
        switch added {
        case 0: "Nothing more here earned a note."
        case 1: "1 more note in the margin."
        default: "\(added) more notes in the margin."
        }
    } catch {
      problem = error.told("Couldn’t add more notes. Try again.")
    }
  }

  func rewrite(_ story: Story, account: AccountReader, every pause: Duration = Alongside.pause)
    async
  {
    guard let sync = story.sync, !writing else { return }
    problem = nil
    notice = nil
    writing = true
    defer { writing = false }
    do {
      let outcome: Found<String> = try await account.invoke(
        "action", "articles:requestReannotate", ["articleId": sync.article])
      if outcome.value == "unchanged" {
        notice = "These notes already use your latest reading."
        return
      }
      for _ in 0..<45 {
        guard (try? await Task.sleep(for: pause)) != nil else { return }
        try? await account.reconcile(story.id, refresh: true)
        guard let now = account.library?.stories.first(where: { $0.id == story.id }) else { return }
        if now.remarks?.map(\.id) != story.remarks?.map(\.id) {
          await account.enrich(story.id)
          return
        }
      }
      notice = "The new notes are taking a while. They appear here when they are ready."
    } catch {
      problem = (error as? Refusal)?.reason ?? "Couldn’t write new margin notes. Try again."
    }
  }
}
