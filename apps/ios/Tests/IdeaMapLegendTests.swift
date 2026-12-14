import XCTest

@testable import Marginalia

final class IdeaMapLegendTests: XCTestCase {
  private func edge(_ a: String, _ b: String, _ reasons: (String, String)...) -> IdeaGraph.Edge {
    IdeaGraph.Edge(
      id: a + b, a: a, b: b, reasons: reasons.map { .init(type: $0.0, text: $0.1) },
      needsAi: false)
  }

  private func node(_ key: String, _ kind: String, _ hop: Int) -> IdeaGraph.Node {
    IdeaGraph.Node(key: key, kind: kind, label: key, via: nil, hop: hop)
  }

  func testALinkSaysWhyInAFewWords() {
    XCTAssertEqual(edge("a", "b", ("linked", "x")).phrase, "you linked these")
    XCTAssertEqual(edge("a", "b", ("connection", "x")).phrase, "Marginalia noticed")
    XCTAssertEqual(edge("a", "b", ("article", "From Rain")).phrase, "from this article")
    XCTAssertEqual(edge("a", "b", ("article", "Both from Rain")).phrase, "same article")
    XCTAssertEqual(
      edge("a", "b", ("tag", "Shared tag: rain"), ("similar", "x")).phrase, "shared tag: rain +1")
    XCTAssertEqual(edge("a", "b").phrase, "")
  }

  func testTheLegendNamesOnlyKindsOnTheMap() {
    let graph = IdeaGraph(
      centre: "a", nodes: [node("a", "vault", 0), node("b", "note", 1), node("c", "note", 1)],
      edges: [])
    XCTAssertEqual(graph.kinds, ["note", "vault"])
    XCTAssertEqual(IdeaGraph.Node.title("answer"), "Marginalia’s answer, kept")
  }

  func testCaptionsKeepClearOfEachOtherAndOfFaintIdeas() {
    let graph = IdeaGraph(
      centre: "a",
      nodes: [node("a", "note", 0), node("b", "note", 1), node("c", "note", 1), node("d", "note", 2)],
      edges: [
        edge("b", "c", ("similar", "x")), edge("a", "b", ("linked", "x")),
        edge("a", "c", ("similar", "x")), edge("a", "d", ("similar", "x")),
      ])
    let found = graph.captions(["a": 7, "b": 4, "c": 8, "d": 10])
    XCTAssertEqual(found.map(\.edge), ["ab", "bc"])
    let crossing = graph.captions(["a": 7, "b": 3, "c": 8, "d": 10])
    XCTAssertEqual(crossing.map(\.edge), ["ab"])
    let crossed = IdeaGraph(
      centre: "a", nodes: ["a", "b", "c", "e"].map { node($0, "note", $0 == "a" ? 0 : 1) },
      edges: [edge("c", "e", ("similar", "x")), edge("a", "b", ("linked", "x"))])
    XCTAssertEqual(
      crossed.captions(["a": 7, "b": 3, "c": 4, "e": 6]).map(\.edge), ["ab"])
  }

  func testACaptionSitsInTheGapBetweenTwoCards() {
    let above = CGPoint(x: 100, y: 50)
    let below = CGPoint(x: 300, y: 166)
    let found = IdeaMapCanvas.caption(from: above, 80, to: below, 90)
    XCTAssertEqual(found.y, 105.5)
    XCTAssertEqual(found.x, 100 + 200 * 55.5 / 116, accuracy: 0.001)
  }
}
