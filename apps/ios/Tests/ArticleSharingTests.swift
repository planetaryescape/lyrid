import XCTest

@testable import Marginalia

@MainActor final class ArticleSharingTests: XCTestCase {
  private var account: AccountReader!
  private var suite = ""
  private var calls = [(path: String, args: [String: Any])]()

  override func setUp() async throws {
    suite = UUID().uuidString
    account = AccountReader(preferences: try XCTUnwrap(UserDefaults(suiteName: suite)))
    account.connected("reader")
    account.scheduled?.cancel()
    account.transport = { [weak self] _, path, args in
      guard let self else { throw ReaderError.service }
      calls.append((path, args))
      return Data(answer(path, args).utf8)
    }
  }

  override func tearDown() async throws {
    account.scheduled?.cancel()
    account.preferences.removePersistentDomain(forName: suite)
  }

  private func answer(_ path: String, _ args: [String: Any]) -> String {
    switch path {
    case "shares:links":
      return
        #"{"kind":"article","everything":null,"margin":{"token":"abc","fullText":true,"takenDown":false},"text":null}"#
    case "shares:unchecked":
      let cursor = (args["paginationOpts"] as? [String: Any])?["cursor"] as? String
      let id = cursor == nil ? "n1" : "n2"
      return
        #"{"page":[{"_id":"\#(id)","type":"crux","anchorText":"One","content":"Two","okToShare":false}],"isDone":\#(cursor != nil),"continueCursor":"next"}"#
    case "shares:uncheckedQuestion": return #"{"question":"Why?","okToShare":true}"#
    case "shares:create": return #""new""#
    default: return "null"
    }
  }

  func testEveryPageOfOlderNotesIsRead() async throws {
    let state = try await account.shareState(of: "a1")
    XCTAssertEqual(state.notes.map(\._id), ["n1", "n2"])
    XCTAssertEqual(state.notes.first?.label, "Crux")
    XCTAssertEqual(state.question?.question, "Why?")
    XCTAssertEqual(state.links?.link(.margin)?.fullText, true)
    XCTAssertNil(state.links?.link(.everything))
  }

  func testTheLinkOpensTheSharedPageOfTheSelectedServer() {
    XCTAssertEqual(
      account.sharedPage("abc").absoluteString, "https://reader.bhekani.com/shared/abc")
  }

  func testALinkSaysWhetherItShowsTheFullText() async throws {
    try await account.shareLink(to: "a1", at: .text, fullText: false)
    let call = try XCTUnwrap(calls.last)
    XCTAssertEqual(call.path, "shares:create")
    XCTAssertEqual(call.args["level"] as? String, "text")
    XCTAssertEqual(call.args["fullText"] as? Bool, false)
  }

  func testABookNeverOffersItsText() {
    func links(_ kind: ShareLinks.Kind) -> ShareLinks {
      ShareLinks(kind: kind, everything: nil, margin: nil, text: nil)
    }
    XCTAssertEqual(links(.book).levels, [.everything, .margin])
    XCTAssertEqual(links(.passage).levels, ShareLevel.allCases)
  }

  func testATakenDownPageClosesEveryChoice() {
    let down = ShareLinks.Link(token: "a", fullText: false, takenDown: true)
    XCTAssertTrue(
      ShareLinks(kind: .article, everything: nil, margin: nil, text: down).takenDown)
  }
}
