import XCTest

@testable import Marginalia

@MainActor final class ReadingRoomTests: XCTestCase {
  func testReportDateFollowsLocalCalendarAndMonthIncludesDaylightSavingChange() throws {
    let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let instant = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-04-01T01:00:00Z"))
    let date = RoomDate(instant, zone: zone)
    XCTAssertEqual(date.today, "2026-03-31")
    XCTAssertEqual(date.monthEnd - date.monthStart, (31 * 24 - 1) * 3_600_000.0)
    XCTAssertEqual(date.arguments(.thirty)["period"] as? String, "30days")
    XCTAssertEqual(date.arguments(.ninety)["timeZone"] as? String, "America/New_York")
  }

  func testFailedReportDoesNotEraseAnotherReportAndCanRetry() async {
    let words = RoomLoad<[String]>()
    let minutes = RoomLoad<Int>()
    await words.fetch { ["ephemera"] }
    await minutes.fetch { throw URLError(.notConnectedToInternet) }
    XCTAssertNotNil(minutes.failure)
    XCTAssertNil(minutes.value)
    XCTAssertEqual(words.value, ["ephemera"])
    await minutes.fetch { 0 }
    XCTAssertNil(minutes.failure)
    XCTAssertEqual(minutes.value, 0)
  }

  func testCancelledReportDoesNotPublishAResultOrAnError() async {
    let report = RoomLoad<String>()
    let task = Task { await report.fetch { "previous reader" } }
    task.cancel()
    await task.value
    XCTAssertNil(report.value)
    XCTAssertNil(report.failure)
  }

  func testPageHistoryDistinguishesUntrackedDaysFromZeroAndUsesScheduledGoal() throws {
    let data = Data(
      """
      {"today":"2024-03-02","timeZone":"Europe/London","trackedFrom":"2024-02-29",
       "visible":true,"goalWords":300,"pendingGoalDay":"2024-03-02","pendingGoalWords":900,
       "history":[{"day":"2024-02-29","creditedWords":300,"goalWords":300}]}
      """.utf8)
    let pages = try JSONDecoder().decode(RoomPages.self, from: data)
    XCTAssertEqual(pages.days(.month), ["2024-03-02", "2024-03-01"])
    XCTAssertEqual(pages.days(.thirty)[2], "2024-02-29")
    XCTAssertEqual(pages.days(.ninety).count, 90)
    XCTAssertEqual(pages.current.goalWords, 900)
    XCTAssertEqual(pages.summary("2024-02-28"), "Not tracked")
    XCTAssertEqual(pages.summary("2024-02-29"), "1 of 1 · Reached")
    XCTAssertEqual(pages.summary("2024-03-01"), "0")
    XCTAssertEqual(RoomPages.format(29), "<0.1")
  }

  func testReadingSummaryUsesLocalHourAcrossTheWeekAndMarksPartialTotals() {
    var heat = [Double](repeating: 0, count: 168)
    heat[6 * 24 + 8] = 12
    heat[3 * 24 + 7] = 13
    heat[12] = 15
    let split = RoomTime.Split(short: 1, middle: 0, long: 1)
    let report = RoomTime(
      activeTimeMs: 40 * 60_000, readingDays: 3, heat: heat, shortSlots: [],
      longSlots: [], weekday: split, weekend: split, partial: true, readsPartial: false, feeds: [])
    XCTAssertTrue(report.description.contains("at least"))
    XCTAssertTrue(report.description.hasSuffix("over 3 days, mostly before 9 am."))
  }

  func testGoalOnlyAcceptsWholePagesInRange() {
    XCTAssertEqual(RoomPages.parse("1"), 1)
    XCTAssertEqual(RoomPages.parse(" 1000 "), 1000)
    for invalid in ["", "-1", "0", "1001", "1.5"] { XCTAssertNil(RoomPages.parse(invalid)) }
  }

  func testEmptyDictionaryScanIsNotFinalUntilComplete() throws {
    let unfinished = Data(#"{"page":[],"done":false,"after":"more","partial":false}"#.utf8)
    let index = try JSONDecoder().decode(RoomWords.Index.self, from: unfinished)
    XCTAssertFalse(index.noMatches)
    XCTAssertEqual(index.after, "more")
    XCTAssertFalse(RoomWords.Index(page: [], done: true, partial: true, after: nil).noMatches)
    XCTAssertTrue(RoomWords.Index(page: [], done: true, partial: false, after: nil).noMatches)
    XCTAssertTrue(RoomWords.options(nil, size: 4)["cursor"] is NSNull)
    XCTAssertEqual(RoomWords.options(index.after, size: 4)["cursor"] as? String, "more")
  }

  func testOriginalSentenceAndBookUnitSurviveDictionaryPaginationAndDeletion() throws {
    let data = Data(
      """
      {"page":[
        {"_id":"1","articleId":"a","word":"stage","sentence":"The world is a stage.","sense":"A platform.",
         "articleGone":false,"unitIndex":4,"paragraphIndex":8,"createdAt":12},
        {"_id":"2","articleId":"b","word":"stage","sentence":"At this stage.","sense":"A point in time.",
         "articleGone":true,"createdAt":5}
      ],"isDone":true,"continueCursor":"end"}
      """.utf8)
    let page = try JSONDecoder().decode(RoomWords.Page.self, from: data)
    XCTAssertEqual(
      page.page.first?.place,
      Notebook.Place(article: "a", quote: "The world is a stage.", paragraph: 8, unit: 4))
    XCTAssertNil(page.page.last?.place)
    XCTAssertEqual(page.page.filter { $0.matches("TIME") }.map(\._id), ["2"])
  }

  func testTopicLinkKeepsPunctuationInOneQueryItem() {
    let topic = RoomTopic(
      name: "C++ & design", minutes: 4, articles: 1, finished: 1, skipped: 0, outcomesPartial: false
    )
    XCTAssertEqual(
      topic.url.absoluteString, "https://reader.bhekani.com/library?topic=C%2B%2B%20%26%20design")
  }
}
