import Foundation

enum DeskTime: Int, CaseIterable, Identifiable, Sendable {
  case five = 5
  case ten = 10
  case twenty = 20
  case open = 30

  var id: Int { rawValue }
  var numeral: String { self == .open ? "30+" : "\(rawValue)" }
  var spoken: String { self == .open ? "30 minutes or more" : "\(rawValue) minutes" }

  func fits(_ minutes: Int) -> Bool { self == .open || minutes <= rawValue }
}

struct DeskPick: Identifiable, Hashable, Sendable {
  enum Role: Sendable { case resume, best, fit, topic, longer }

  let id: UUID
  let minutes: Int
  let role: Role
  let reason: String
}

struct DeskDeck: Equatable, Sendable {
  let time: DeskTime?
  let topic: String
  let lastRead: String
  let offers: [DeskPick]
  let longer: DeskPick?

  init(stories: [Story], time: DeskTime? = nil, topic: String = "", lastRead: String = "") {
    let topic = topic.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = topic.isEmpty ? Self.nextParts(stories, lastRead: lastRead) : nil
    let candidates = stories.enumerated().compactMap { order, story -> Candidate? in
      guard !story.finished, !story.paragraphs.isEmpty else { return nil }
      if let parts, story.sync?.unit != nil, !parts.contains(story.id) { return nil }
      var match: Match?
      if !topic.isEmpty {
        guard let found = Match(story, topic: topic) else { return nil }
        match = found
      }
      return Candidate(story: story, minutes: story.remainingMinutes, order: order, match: match)
    }
    var fitting = candidates.filter { time?.fits($0.minutes) ?? true }
      .sorted { $0.precedes($1, time: time) }
    var resume: UUID?
    if time == nil, topic.isEmpty,
      let index = fitting.firstIndex(where: { $0.story.id.uuidString == lastRead })
        ?? fitting.firstIndex(where: { $0.story.position > 0 })
    {
      let current = fitting.remove(at: index)
      resume = current.story.id
      fitting.insert(current, at: 0)
    }

    self.time = time
    self.topic = topic
    self.lastRead = lastRead
    offers = fitting.map { candidate in
      let role: DeskPick.Role =
        candidate.story.id == resume
        ? .resume : !topic.isEmpty ? .topic : time == nil ? .best : .fit
      return candidate.pick(role, time: time)
    }
    longer =
      fitting.isEmpty
      ? candidates.min { ($0.minutes, $0.order) < ($1.minutes, $1.order) }?
        .pick(.longer, time: time) : nil
  }

  private static func nextParts(_ stories: [Story], lastRead: String) -> Set<UUID> {
    var next = [String: Story]()
    func score(_ story: Story) -> (Int, Int) {
      let begun = story.id.uuidString == lastRead ? 2 : story.position > 0 ? 1 : 0
      return (begun, -(story.sync?.unit ?? 0))
    }
    for story in stories where !story.finished && !story.paragraphs.isEmpty {
      guard let sync = story.sync, sync.unit != nil else { continue }
      if let held = next[sync.article], score(held) >= score(story) { continue }
      next[sync.article] = story
    }
    return Set(next.values.map(\.id))
  }

  private struct Candidate {
    let story: Story
    let minutes: Int
    let order: Int
    let match: Match?

    var saved: Bool { story.saved ?? false }

    func precedes(_ other: Candidate, time: DeskTime?) -> Bool {
      let first = (match?.rank ?? 0, score(time), -order)
      let second = (other.match?.rank ?? 0, other.score(time), -other.order)
      return first > second
    }

    func score(_ time: DeskTime?) -> Int {
      guard let time else { return saved ? 1 : 0 }
      return (saved ? 4 : 0) - abs(minutes - time.rawValue) * 2
    }

    func pick(_ role: DeskPick.Role, time: DeskTime?) -> DeskPick {
      DeskPick(id: story.id, minutes: minutes, role: role, reason: reason(role, time: time))
    }

    func reason(_ role: DeskPick.Role, time: DeskTime?) -> String {
      if role == .longer { return "The shortest is \(minutes) min." }
      if role == .resume { return "Pick up where you stopped." }
      if let match { return match.reason }
      if saved { return "You saved this for later." }
      if story.position > 0 { return "You have already started this one." }
      switch time {
      case .open:
        return minutes >= 20 ? "A long read, for when you have room." : "Leaves you time to spare."
      case .some(let time):
        return minutes * 2 <= time.rawValue
          ? "Short, with time to spare." : "You can finish it in \(time.rawValue) minutes."
      case nil:
        if order == 0 { return "Your newest article." }
        return minutes <= 10
          ? "Short enough for one sitting." : "A longer read, for when you have the time."
      }
    }
  }

  private struct Match {
    let rank: Int
    let reason: String

    init?(_ story: Story, topic: String) {
      let terms = topic.split(whereSeparator: \.isWhitespace)
      func covers(_ text: String) -> Bool {
        terms.allSatisfy { text.localizedStandardContains($0) }
      }
      if covers(story.title) {
        rank = 4
        reason = "“\(topic)” is in the title."
      } else if covers(story.source) {
        rank = 3
        reason = "From \(story.source)."
      } else if story.notes.values.contains(where: covers) {
        rank = 2
        reason = "“\(topic)” is in your notes."
      } else if let index = story.paragraphs.firstIndex(where: covers) {
        rank = 1
        reason = "“\(topic)” comes up in paragraph \(index + 1)."
      } else if covers(([story.title] + story.paragraphs).joined(separator: "\n")) {
        rank = 0
        reason = "Your words come up in different parts of this."
      } else {
        return nil
      }
    }
  }
}
