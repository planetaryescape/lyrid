import Foundation

struct ReadingTime: Codable, Equatable {
  let id: UUID
  let start: Date
  var end: Date
  var timeZone: String?
  var pageCredit: PageCredit?
  func day(in zone: String) -> String {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(identifier: zone)
    format.dateFormat = "yyyy-MM-dd"
    return format.string(from: start)
  }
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
    guard account.measuring(story.accountID), story.sync != nil, story.sync?.unit == nil,
      phase == .active
    else { return }
    let start = Date()
    lastActivity = start
    var sample = ReadingTime(
      id: UUID(), start: start, end: start,
      timeZone: story.pageSource?.timeZone ?? TimeZone.current.identifier)
    var clock = PageClock()
    var saved = start
    while !Task.isCancelled {
      do { try await Task.sleep(for: .seconds(2)) } catch { return }
      let now = Date()
      guard account.measuring(story.accountID), phase == .active else { return }
      var calendar = Calendar.current
      if let zone = story.pageSource?.timeZone, let timeZone = TimeZone(identifier: zone) {
        calendar.timeZone = timeZone
      }
      if sample.timeZone != calendar.timeZone.identifier
        || !calendar.isDate(sample.start, inSameDayAs: now)
      {
        sample = ReadingTime(
          id: UUID(), start: now, end: now, timeZone: calendar.timeZone.identifier)
      }
      let previous = sample.active
      sample.tick(
        at: now, lastActivity: lastActivity,
        listening: player.playing && player.story?.id == story.id)
      if var source = story.pageSource {
        let listening = player.playing && player.story?.id == story.id
        let ms = readingText && !listening ? sample.active - previous : 0
        clock.count(ms, visible: visibleCells, source: &source, sample: &sample)
        if source != story.pageSource { story.pageSource = source }
      }
      if story.readingTimes == nil { story.readingTimes = [:] }
      story.readingTimes?[sample.id] = sample
      if now.timeIntervalSince(saved) >= 30 {
        saved = now
        library.save()
      }
    }
  }
}
