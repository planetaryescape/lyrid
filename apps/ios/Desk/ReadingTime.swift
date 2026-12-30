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
    var pendingSource = story.pageSource
    var sourceDirty = false
    var sampleDirty = false
    var saved = start

    func commitPending(save: Bool) {
      guard sampleDirty || sourceDirty else { return }
      var updated = story
      if sourceDirty, let source = pendingSource {
        updated.pageSource = source
        sourceDirty = false
      }
      if sampleDirty {
        if updated.readingTimes == nil { updated.readingTimes = [:] }
        updated.readingTimes?[sample.id] = sample
        sampleDirty = false
      }
      story = updated
      if save { library.saveAside() }
    }

    defer { commitPending(save: false) }

    while !Task.isCancelled {
      do { try await Task.sleep(for: .seconds(2)) } catch { return }
      let now = Date()
      guard account.measuring(story.accountID), phase == .active else { return }
      if !sourceDirty, pendingSource == nil, let latest = story.pageSource {
        pendingSource = latest
      }
      var calendar = Calendar.current
      if let zone = pendingSource?.timeZone, let timeZone = TimeZone(identifier: zone) {
        calendar.timeZone = timeZone
      }
      if sample.timeZone != calendar.timeZone.identifier
        || !calendar.isDate(sample.start, inSameDayAs: now)
      {
        if !scroll.scrolling { commitPending(save: false) }
        sample = ReadingTime(
          id: UUID(), start: now, end: now, timeZone: calendar.timeZone.identifier)
      }
      let previous = sample.active
      sample.tick(
        at: now, lastActivity: lastActivity,
        listening: player.playing && player.story?.id == story.id)
      sampleDirty = true
      if var source = pendingSource {
        let listening = player.playing && player.story?.id == story.id
        let ms = readingText && !listening ? sample.active - previous : 0
        let before = source
        clock.count(ms, visible: visibleCells, source: &source, sample: &sample)
        if source != before {
          pendingSource = source
          sourceDirty = true
        }
      }
      if now.timeIntervalSince(saved) >= 30 && !scroll.scrolling {
        saved = now
        commitPending(save: true)
      }
    }
  }
}
