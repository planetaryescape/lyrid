import Foundation

struct ReadingTime: Codable, Equatable {
  let id: UUID
  let start: Date
  var end: Date
  var active = 0
  var visible = 0

  mutating func tick(at now: Date, lastActivity: Date, listening: Bool) {
    let elapsed = now.timeIntervalSince(end)
    guard elapsed > 0 else { return }
    defer { end = now }
    guard elapsed <= 5 else { return }
    visible += Int(elapsed * 1000)
    let remaining = max(0, lastActivity.addingTimeInterval(90).timeIntervalSince(end))
    active += Int((listening ? elapsed : min(elapsed, remaining)) * 1000)
  }
}

extension Reader {
  @MainActor func measureReading() async {
    guard story.sync != nil, story.sync?.unit == nil, phase == .active else { return }
    let start = Date()
    lastActivity = start
    var sample = ReadingTime(id: UUID(), start: start, end: start)
    var saved = start
    while !Task.isCancelled {
      do { try await Task.sleep(for: .seconds(2)) } catch { return }
      let now = Date()
      guard phase == .active else { return }
      if !Calendar.current.isDate(sample.start, inSameDayAs: now) {
        sample = ReadingTime(id: UUID(), start: now, end: now)
      }
      sample.tick(
        at: now, lastActivity: lastActivity,
        listening: player.playing && player.story?.id == story.id)
      if story.readingTimes == nil { story.readingTimes = [:] }
      story.readingTimes?[sample.id] = sample
      if now.timeIntervalSince(saved) >= 30 {
        saved = now
        library.save()
      }
    }
  }
}
