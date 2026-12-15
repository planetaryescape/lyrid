import XCTest

@testable import Marginalia

@MainActor final class MarginThoughtsTests: XCTestCase {
  private let notes = [
    OwnNote(label: "your note on “Docks” ¶2", text: "Cranes set the pace of a port."),
    OwnNote(label: "your reflection on “Ships”", text: "Size hides risk."),
  ]

  func testPreparingNotesNeverCrossesAccountsOrLocalImports() {
    var story = Story(title: "The Ferry", paragraphs: ["Here", "There"], accountID: "a")
    story.notes = [0: "the selection", 1: "nearby"]
    var local = Story(title: "Local", paragraphs: ["In a journal"])
    local.notes = [0: "stays private"]
    var other = Story(title: "Other", paragraphs: ["Elsewhere"], accountID: "b")
    other.reflection = "someone else's reflection"
    let shelf = [local, story, other]
    XCTAssertEqual(Insights.notes(for: story, among: shelf, except: 0).map(\.text), ["nearby"])
    XCTAssertEqual(
      Insights.notes(for: local, among: shelf, except: 1).map(\.text), ["stays private"])
  }

  func testAutomaticSuggestionsRespectBothSwitchesAndTheDeviceSetting() throws {
    let name = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let account = AccountReader(preferences: defaults)
    let story = Story(
      title: "Sea", paragraphs: ["Water"], accountID: "a", sync: ReaderSync(article: "a1"))
    XCTAssertFalse(account.canPrepare(story))
    account.owner = "a"
    XCTAssertTrue(account.canPrepare(story))
    for key in ["marginSuggestions", "readerMargins"] {
      defaults.set(false, forKey: key)
      XCTAssertFalse(account.canPrepare(story))
      defaults.removeObject(forKey: key)
    }
    defaults.set(true, forKey: Companion.deviceOnlyKey)
    XCTAssertFalse(account.canPrepare(story))
  }

  func testDeviceOnlyNeverDispatchesAnOnlineAnswer() async throws {
    let name = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let account = AccountReader(preferences: defaults)
    account.owner = "a"
    defaults.set(true, forKey: Companion.deviceOnlyKey)
    var called = [String]()
    account.transport = { _, path, _ in
      called.append(path); return Data("null".utf8)
    }
    for path in Companion.onlineOnly {
      do {
        let _: Acknowledgement = try await account.invoke("action", path, [:])
        XCTFail("Unexpected request to \(path)")
      } catch is Refusal {}
    }
    try await account.send("readingActivity:checkpoint", [:])
    XCTAssertEqual(called, ["readingActivity:checkpoint"])
  }

  func testDeviceSearchUsesOnlyMatchingDownloadsFromThisAccount() async throws {
    let mine = Story(
      title: "River", paragraphs: ["The ferry left the wharf."], accountID: "a",
      sync: ReaderSync(article: "mine"))
    let other = Story(
      title: "Ferry", paragraphs: ["The ferry came back."], accountID: "b",
      sync: ReaderSync(article: "other"))
    let local = Story(title: "Ferry", paragraphs: ["An unpublished crossing"])
    let sources = try await ReadingSource.best(
      in: [mine, other, local], owner: "a", question: "Find the ferry")
    XCTAssertEqual(sources.map(\.row.id), ["mine"])
    XCTAssertEqual(sources.first?.passage, mine.paragraphs.first)
    let absent = try await ReadingSource.best(in: [mine], owner: "a", question: "Find the railway")
    XCTAssertTrue(absent.isEmpty)
  }

  func testReadsRemarksHoweverTheModelDressesThem() throws {
    XCTAssertEqual(
      try MarginThoughts.remark("Pushback: The cost is never counted.", notes: []),
      "Pushback · The cost is never counted.")
    XCTAssertEqual(
      try MarginThoughts.remark("**Question:** Who pays for the delay?\n", notes: []),
      "Question · Who pays for the delay?")
    XCTAssertEqual(
      try MarginThoughts.remark("Connection 2: Both hide the same risk.", notes: notes),
      "Connection · your reflection on “Ships”\nBoth hide the same risk.")
    XCTAssertNil(try MarginThoughts.remark("Nothing.", notes: notes))
    XCTAssertEqual(
      try MarginThoughts.remark(
        "The passage rests on one port.\n\nPushback: One port proves little.", notes: []),
      "Pushback · One port proves little.")
  }

  func testNeverInventsAConnectionAndRejectsOtherProse() throws {
    XCTAssertThrowsError(
      try MarginThoughts.remark("Connection 3: A third note agrees.", notes: notes))
    XCTAssertThrowsError(try MarginThoughts.remark("Connection: It agrees.", notes: notes))
    XCTAssertThrowsError(
      try MarginThoughts.remark("Question the cranes and you question the port.", notes: notes))
    XCTAssertThrowsError(try MarginThoughts.remark("The author argues for cranes.", notes: notes))
    XCTAssertThrowsError(try MarginThoughts.remark("Pushback:", notes: notes))
  }

  func testReadsAllFourClosingLinesOrNone() throws {
    let reply = """
      **Strongest:** Cranes set the pace.
      - Weakest assumption: Demand stays flat.
      Counterview: Smaller ports adapt faster.

      Question: What would change your mind?
      """
    let closing = try MarginThoughts.closing(reply)
    XCTAssertEqual(closing.strongest, "Cranes set the pace.")
    XCTAssertEqual(closing.weakest, "Demand stays flat.")
    XCTAssertEqual(closing.counterview, "Smaller ports adapt faster.")
    XCTAssertEqual(closing.question, "What would change your mind?")
    XCTAssertThrowsError(try MarginThoughts.closing("Strongest: Only this."))
  }

  func testSendsOnlyTheNeighbouringParagraphsAndFitsTheServer() throws {
    let lines = (0..<9).map { "Paragraph \($0)" }
    let long = (0..<3).map { OwnNote(label: "\($0)", text: String(repeating: "é", count: 900)) }
    let request = MarginThoughts.remarkRequest(lines, at: 5, title: "Docks", notes: long)
    XCTAssertEqual(request["paragraphs"] as? [String], Array(lines[3...7]))
    XCTAssertEqual(request["paragraphIndex"] as? Int, 2)
    XCTAssertEqual(request["selection"] as? String, "Paragraph 5")
    XCTAssertNil(request["articleId"])
    let question = try XCTUnwrap(request["question"] as? String)
    XCTAssertLessThan(question.utf16.count, 2000)
    XCTAssertTrue(question.contains("\n3. é"))
    let first = MarginThoughts.remarkRequest(lines, at: 0, title: "Docks", notes: [])
    XCTAssertEqual(first["paragraphs"] as? [String], Array(lines[0...2]))
    XCTAssertEqual(first["paragraphIndex"] as? Int, 0)
    XCTAssertTrue(JSONSerialization.isValidJSONObject(first))
    XCTAssertTrue(
      JSONSerialization.isValidJSONObject(
        MarginThoughts.closingRequest(Story(title: "Docks", paragraphs: lines))))
  }

  func testACloudNothingIsAnAnswerAndAnUnreadableOneIsNot() async throws {
    var device = 0
    let local: () async throws -> String? = {
      device += 1
      return "Question · From here?"
    }
    let quiet = try await Companion.first(
      deviceOnly: false, cloud: { try MarginThoughts.remark("Nothing", notes: []) }, device: local)
    XCTAssertNil(quiet.value)
    XCTAssertFalse(quiet.onDevice)
    XCTAssertEqual(device, 0)
    let fallback = try await Companion.first(
      deviceOnly: false, cloud: { try MarginThoughts.remark("Well, cranes.", notes: []) },
      device: local)
    XCTAssertEqual(fallback.value, "Question · From here?")
    XCTAssertTrue(fallback.onDevice)
    _ = try await Companion.first(
      deviceOnly: true,
      cloud: {
        XCTFail("Sent text although the reader chose this device only")
        return nil
      }, device: local)
    XCTAssertEqual(device, 2)
  }
}
