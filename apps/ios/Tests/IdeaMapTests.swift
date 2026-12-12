import XCTest

@testable import Marginalia

@MainActor final class IdeaMapTests: XCTestCase {
  private let base = """
    {"centre":"note:a","nodes":[{"key":"note:a","label":"The rain","kind":"note","hop":0}],"edges":[]}
    """
  private let detail = """
    {"key":"note:a","kind":"note","text":"The rain","quote":"here it falls","articleId":"book","createdAt":100,"canWrite":true}
    """
  private let expanded = """
    {"centre":"note:a","nodes":[{"key":"note:a","label":"The rain","kind":"note","hop":0},
    {"key":"vault:Rain.md","label":"Rain","kind":"vault","hop":1,"via":"chunk-b"}],
    "edges":[{"id":"pair","a":"note:a","b":"vault:Rain.md","needsAi":true,
    "reasons":[{"type":"similar","text":"Close in meaning"}]}]}
    """

  func testMapKeepsVaultPassageAndExplainsOnlyOnRequest() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    var calls: [String] = []
    reader.transport = { [base, detail, expanded] kind, path, args in
      calls.append(path)
      switch path {
      case "ideaGraph:graph":
        if let hints = args["similar"] as? [[String: String]] {
          XCTAssertEqual(hints.first?["via"], "chunk-b")
          XCTAssertEqual(args["centre"] as? String, "note:a")
          return Data(expanded.utf8)
        }
        return Data(base.utf8)
      case "ideaGraph:node": return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        XCTAssertEqual(kind, "action")
        return Data(#"[{"key":"vault:Rain.md","via":"chunk-b"}]"#.utf8)
      default: throw ReaderError.service
      }
    }
    await model.load(reader)
    XCTAssertEqual(
      calls,
      ["ideaGraph:graph", "ideaGraph:node", "actions/ideaNeighbours:similar", "ideaGraph:graph"])
    let graph = try XCTUnwrap(model.graph)
    let edge = try XCTUnwrap(graph.edges.first)
    XCTAssertEqual(
      graph.explanationArguments(edge), ["a": "note:a", "b": "vault:Rain.md", "bVia": "chunk-b"])
    XCTAssertEqual(
      graph.nodes.filter { graph.lists(edge, under: $0) }.map(\.key), ["vault:Rain.md"])
    let a = try XCTUnwrap(graph.current)
    let b = try XCTUnwrap(graph.node("vault:Rain.md"))
    XCTAssertEqual(graph.edge(between: b, and: a).id, "pair")
  }

  func testVectorFailureRetainsMapAndSavingPinsNewNote() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    var pins = [String]()
    var requests = 0
    reader.transport = { [base, detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        if let pin = args["pin"] as? String { pins.append(pin) }
        return Data(base.utf8)
      case "ideaGraph:node": return Data(detail.utf8)
      default:
        requests += 1
        throw ReaderError.service
      }
    }
    await model.load(reader)
    XCTAssertNotNil(model.issue)
    XCTAssertEqual(model.detail?.text, "The rain")
    await model.load(reader, target: model.graph?.current?.reference, pin: "note:new")
    XCTAssertEqual(pins, ["note:new"])
    XCTAssertEqual(requests, 1)
    XCTAssertFalse(model.loading)
    XCTAssertNil(model.issue)
  }

  func testMissingIdeaDoesNotReplaceSelectionWithServerFallback() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    reader.transport = { [base, detail] _, path, _ in
      switch path {
      case "ideaGraph:graph": return Data(base.utf8)
      case "ideaGraph:node": return Data(detail.utf8)
      default: return Data("[]".utf8)
      }
    }
    await model.load(reader)
    await model.load(reader, target: .init(key: "note:deleted"))
    XCTAssertEqual(model.graph?.centre, "note:a")
    XCTAssertTrue(model.history.isEmpty)
    XCTAssertNotNil(model.issue)
  }

  func testJumpResolvesBookUnitAndQuotedParagraph() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    reader.transport = { _, path, args in
      XCTAssertEqual(path, "userNotes:getPreviewById")
      XCTAssertEqual(args["noteId"] as? String, "a")
      return Data(
        """
        {"_id":"a","contentPlain":"The rain","selectedText":"here it falls","articleId":"book","unitIndex":4,"createdAt":10,"updatedAt":11}
        """.utf8)
    }
    let node = try JSONDecoder().decode(IdeaGraph.Detail.self, from: Data(detail.utf8))
    let place = try await node.place(using: reader)
    XCTAssertEqual(place.unit, 4)
    XCTAssertEqual(
      place.index(in: Story(title: "Rain", paragraphs: ["First", "Here it falls again."])), 1)
    XCTAssertTrue(place.url.absoluteString.contains("unit=4"))
  }

  func testJumpUsesHighlightIdWhenWordsRepeatInSeveralParts() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    reader.transport = { _, path, args in
      XCTAssertEqual(path, "highlights:listByArticle")
      XCTAssertEqual(args["articleId"] as? String, "book")
      XCTAssertNil(args["unitIndex"])
      return Data(
        """
        [{"_id":"a","articleId":"book","text":"Rain","kind":"highlight","paragraphIndex":0,"unitIndex":1,"createdAt":10},
        {"_id":"b","articleId":"book","text":"Rain","kind":"highlight","paragraphIndex":2,"unitIndex":4,"createdAt":13}]
        """.utf8)
    }
    let json = """
      {"key":"highlight:b","kind":"highlight","text":"Rain","articleId":"book","createdAt":13,"canWrite":true}
      """
    let node = try JSONDecoder().decode(IdeaGraph.Detail.self, from: Data(json.utf8))
    let place = try await node.place(using: reader)
    XCTAssertEqual(place.unit, 4)
    XCTAssertEqual(
      place.index(in: Story(title: "Rain", paragraphs: ["Rain", "First", "Rain again."])), 2)
  }

  func testAllFifteenIdeasHaveDistinctPositions() {
    let nodes = (0..<15).map { index in
      IdeaGraph.Node(
        key: "note:\(index)", kind: "note", label: "Note", via: nil,
        hop: index == 0 ? 0 : index <= 7 ? 1 : 2)
    }
    let graph = IdeaGraph(centre: "note:0", nodes: nodes, edges: [])
    XCTAssertEqual(graph.slots["note:0"], 7)
    XCTAssertEqual(Set(graph.slots.values), Set(0..<15))
  }
}
