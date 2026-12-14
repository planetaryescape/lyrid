import XCTest

@testable import Marginalia

@MainActor final class ReadingDisplayTests: XCTestCase {
  private var calls = [(path: String, args: [String: Any])]()
  private var answers = [String: String]()
  private var claimed = "true"

  private func pages(
    _ words: Int, goal: String = "3000", visible: Bool = true, row: Bool = true,
    pending: String = "null"
  ) -> String {
    let today =
      row ? #"{"day":"2026-12-13","creditedWords":\#(words),"goalWords":\#(goal)}"# : ""
    return """
      {"today":"2026-12-13","timeZone":"Europe/London","trackedFrom":"2026-12-10",
       "visible":\(visible),"goalWords":\(goal),"pendingGoalWords":600,"pendingGoalDay":\(pending),
       "history":[\(today)]}
      """
  }

  private func account() -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "me"
    account.transport = { [weak self] _, path, args in
      guard let self else { throw ReaderError.service }
      calls.append((path, args))
      if path == "readingPages:claimCelebration" { return Data(claimed.utf8) }
      guard let json = answers[path] else { throw ReaderError.service }
      return Data(json.utf8)
    }
    return account
  }

  private var time: String {
    let slots = "[" + Array(repeating: "0", count: 168).joined(separator: ",") + "]"
    return """
      {"activeTimeMs":5400000,"readingDays":4,"heat":\(slots),"shortSlots":\(slots),
       "longSlots":\(slots),"weekday":{"short":0,"middle":0,"long":0},
       "weekend":{"short":0,"middle":0,"long":0},"partial":false,"readsPartial":false,"feeds":[]}
      """
  }

  func testCelebratesOnlyWhenReadingCrossesTheGoal() async {
    let account = account()
    let celebration = PageCelebration()
    answers["readingPages:overview"] = pages(3200)
    await celebration.check(account)
    XCTAssertNil(celebration.message)
    answers["readingPages:overview"] = pages(2900)
    await celebration.check(account)
    answers["readingPages:overview"] = pages(3300)
    await celebration.check(account)
    XCTAssertEqual(
      celebration.message, "Daily goal reached. \(RoomPages.format(3300)) estimated pages today.")
    XCTAssertEqual(
      calls.filter { $0.path == "readingPages:claimCelebration" }.map { $0.args["day"] as? String },
      ["2026-12-13"])
  }

  func testAnotherDeviceThatClaimedItFirstKeepsThisOneQuiet() async {
    claimed = "false"
    let account = account()
    let celebration = PageCelebration()
    answers["readingPages:overview"] = pages(2900)
    await celebration.check(account)
    answers["readingPages:overview"] = pages(3300)
    await celebration.check(account)
    XCTAssertNil(celebration.message)
  }

  func testChangedOrHiddenGoalsDoNotCelebrate() {
    let old = PageCelebration.Mark(day: "a", words: 100, goal: 600, visible: true)
    XCTAssertTrue(
      PageCelebration.Mark(day: "a", words: 600, goal: 600, visible: true).crossed(from: old))
    XCTAssertFalse(
      PageCelebration.Mark(day: "a", words: 600, goal: 300, visible: true).crossed(from: old))
    XCTAssertFalse(
      PageCelebration.Mark(day: "b", words: 600, goal: 600, visible: true).crossed(from: old))
    XCTAssertFalse(
      PageCelebration.Mark(day: "a", words: 600, goal: 600, visible: false).crossed(from: old))
    XCTAssertFalse(
      PageCelebration.Mark(day: "a", words: 600, goal: 600, visible: true).crossed(from: nil))
  }

  func testANewDayStartsTrackingAndAFailureIsKept() async {
    let account = account()
    let celebration = PageCelebration()
    answers["readingPages:overview"] = pages(0, row: false)
    await celebration.check(account)
    XCTAssertTrue(celebration.failed)
    answers["readingPages:initializeDay"] = "null"
    await celebration.check(account)
    XCTAssertFalse(celebration.failed)
    let started = calls.last { $0.path == "readingPages:initializeDay" }
    XCTAssertEqual(started?.args["timeZone"] as? String, "Europe/London")
  }

  func testDisplayShowsTodayTheWeekAndTheMonth() async {
    let account = account()
    answers = [
      "readingPages:overview": pages(1500, pending: #""2026-12-14""#),
      "stats:readingRoom": time,
    ]
    let board = DisplayBoard()
    await board.load(account)
    XCTAssertEqual(board.goalLine, "5 pages to your goal")
    XCTAssertEqual(board.week.map(\.day).first, "2026-12-07")
    XCTAssertEqual(board.week.map(\.day).last, "2026-12-13")
    XCTAssertEqual(board.week.map(\.tracked), [false, false, false, true, true, true, true])
    XCTAssertEqual(board.week.last?.words, 1500)
    XCTAssertEqual(board.peak, 1500)
    XCTAssertEqual(board.pending?.hasSuffix(": 2 pages a day"), true)
    let asked = calls.first { $0.path == "stats:readingRoom" }?.args
    XCTAssertEqual(asked?["period"] as? String, "30days")
    XCTAssertEqual(asked?["timeZone"] as? String, "Europe/London")
  }

  func testDisplayKeepsItsTotalsWhenTheConnectionDrops() async {
    let account = account()
    answers = ["readingPages:overview": pages(3000), "stats:readingRoom": time]
    let board = DisplayBoard()
    await board.load(account)
    XCTAssertEqual(board.goalLine, "Daily goal reached")
    answers = [:]
    await board.load(account)
    XCTAssertTrue(board.failed)
    XCTAssertEqual(board.words, 3000)
    account.owner = nil
    await board.load(account)
    XCTAssertNil(board.pages)
  }

  func testDurationsReadLikeTheWebsite() {
    XCTAssertEqual(ReadingWords.duration(60_000), "1 minute")
    XCTAssertEqual(ReadingWords.duration(45 * 60_000), "45 minutes")
    XCTAssertEqual(ReadingWords.duration(80 * 60_000), "1 hour 30 minutes")
    XCTAssertEqual(ReadingWords.duration(110 * 60_000), "2 hours")
    XCTAssertEqual(ReadingWords.duration(630 * 60_000), "11 hours")
  }
}
