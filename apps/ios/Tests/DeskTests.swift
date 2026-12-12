import XCTest

@testable import Marginalia

final class DeskTests: XCTestCase {
  private func story(_ title: String, _ minutes: Int) -> Story {
    let paragraph = Array(repeating: "word", count: 210).joined(separator: " ")
    return Story(title: title, paragraphs: Array(repeating: paragraph, count: minutes))
  }

  func testOffersOnlyWhatFitsClosestFirst() {
    let stories = [story("Long", 14), story("Short", 3), story("Exact", 10), story("Near", 8)]
    let deck = DeskDeck(stories: stories, time: .ten)
    XCTAssertEqual(deck.offers.map(\.id), [stories[2].id, stories[3].id, stories[1].id])
    XCTAssertNil(deck.longer)
  }

  func testLabelsShortestArticleWhenNothingFits() {
    let stories = [story("Longest", 40), story("Shortest", 14), story("Middle", 22)]
    let deck = DeskDeck(stories: stories, time: .five)
    XCTAssertTrue(deck.offers.isEmpty)
    XCTAssertEqual(deck.longer?.id, stories[1].id)
    XCTAssertEqual(deck.longer?.role, .longer)
    XCTAssertEqual(deck.longer?.reason, "The shortest is 14 min.")
  }

  func testOpenEndedTimeAcceptsArticlesPastThirtyMinutes() {
    let stories = [story("Short", 4), story("Epic", 45), story("Half hour", 31)]
    let deck = DeskDeck(stories: stories, time: .open)
    XCTAssertEqual(deck.offers.map(\.id), [stories[2].id, stories[1].id, stories[0].id])
  }

  func testSavedWinsOnlyWhenClose() {
    var saved = story("Saved", 9)
    saved.saved = true
    let exact = story("Exact", 10)
    XCTAssertEqual(DeskDeck(stories: [exact, saved], time: .ten).offers.first?.id, saved.id)

    var distant = story("Distant", 4)
    distant.saved = true
    XCTAssertEqual(DeskDeck(stories: [exact, distant], time: .ten).offers.first?.id, exact.id)
  }

  func testSavedNeverBreaksTheTimeLimit() {
    var saved = story("Saved", 11)
    saved.saved = true
    let short = story("Short", 2)
    XCTAssertEqual(DeskDeck(stories: [saved, short], time: .ten).offers.map(\.id), [short.id])
  }

  func testRestingDeskContinuesLastReadBeforeSavedAndNewest() {
    var saved = story("Saved", 5)
    saved.saved = true
    var reading = story("Reading", 12)
    reading.position = 3
    let newest = story("Newest", 5)
    let deck = DeskDeck(stories: [newest, saved, reading], lastRead: reading.id.uuidString)
    XCTAssertEqual(deck.offers.map(\.id), [reading.id, saved.id, newest.id])
    XCTAssertEqual(deck.offers.map(\.role), [.resume, .best, .best])
  }

  func testFinishedLastReadIsNeverOffered() {
    var finished = story("Finished", 5)
    finished.finished = true
    let next = story("Next", 5)
    let deck = DeskDeck(stories: [finished, next], lastRead: finished.id.uuidString)
    XCTAssertEqual(deck.offers.map(\.id), [next.id])
    XCTAssertEqual(deck.offers.first?.role, .best)
  }

  func testStartedArticleFitsByTimeLeft() {
    var reading = story("Reading", 20)
    reading.position = 17
    let deck = DeskDeck(stories: [reading], time: .five)
    XCTAssertEqual(deck.offers.map(\.id), [reading.id])
    XCTAssertEqual(deck.offers.first?.minutes, reading.remainingMinutes)
  }

  func testTopicPutsTitleMatchBeforeTextMatch() {
    var mention = story("Kitchens", 2)
    mention.paragraphs[1] = "She poured the tea."
    let title = story("Tea and time", 2)
    let deck = DeskDeck(stories: [mention, story("Trains", 2), title], topic: " tea ")
    XCTAssertEqual(deck.offers.map(\.id), [title.id, mention.id])
    XCTAssertEqual(deck.offers.last?.reason, "“tea” comes up in paragraph 2.")
  }

  func testTopicRespectsTimeAndOffersShortestOnThatTopic() {
    let stories = [story("Tea at length", 25), story("Tea in brief", 12), story("Trains", 3)]
    let fitting = DeskDeck(stories: stories, time: .twenty, topic: "tea")
    XCTAssertEqual(fitting.offers.map(\.id), [stories[1].id])
    let tight = DeskDeck(stories: stories, time: .five, topic: "tea")
    XCTAssertTrue(tight.offers.isEmpty)
    XCTAssertEqual(tight.longer?.id, stories[1].id)
  }

  func testNothingToOfferWithoutReadableUnreadArticles() {
    var finished = story("Finished", 5)
    finished.finished = true
    let blank = Story(title: "Blank", paragraphs: [])
    let deck = DeskDeck(stories: [finished, blank], time: .ten)
    XCTAssertTrue(deck.offers.isEmpty)
    XCTAssertNil(deck.longer)
  }
}
