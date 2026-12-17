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

  func testBackAndForwardHitCacheWithZeroNetworkCalls() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    var calls = [String]()
    let graphB = """
      {"centre":"note:b","nodes":[{"key":"note:b","label":"Second","kind":"note","hop":0},
      {"key":"note:a","label":"The rain","kind":"note","hop":1}],"edges":[]}
      """
    let detailB = """
      {"key":"note:b","kind":"note","text":"Second thought","articleId":"book","createdAt":200,"canWrite":true}
      """
    reader.transport = { [base, detail] _, path, args in
      calls.append(path)
      switch path {
      case "ideaGraph:graph":
        if args["centre"] as? String == "note:b" { return Data(graphB.utf8) }
        return Data(base.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "note:b" { return Data(detailB.utf8) }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }
    await model.load(reader)
    await model.load(reader, target: .init(key: "note:b"))
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertEqual(model.history, [.init(key: "note:a")])
    let countAfterB = calls.count
    await model.back(reader)
    XCTAssertEqual(model.graph?.centre, "note:a")
    XCTAssertEqual(model.detail?.text, "The rain")
    XCTAssertEqual(model.forwardHistory, [.init(key: "note:b")])
    XCTAssertEqual(calls.count, countAfterB)
    await model.forward(reader)
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertEqual(model.detail?.text, "Second thought")
    XCTAssertEqual(calls.count, countAfterB)
  }

  func testPrefetchWarmsNeighboursAndClearsOnOwnerChange() async throws {
    let reader = AccountReader()
    reader.owner = "reader-1"
    let model = IdeaMapModel(prefetchNeighbors: true)
    let graphA = """
      {"centre":"note:a","nodes":[{"key":"note:a","label":"The rain","kind":"note","hop":0},
      {"key":"note:b","label":"Second","kind":"note","hop":1}],"edges":[{"id":"ab","a":"note:a","b":"note:b","needsAi":false,"reasons":[{"type":"linked","text":"You linked these"}]}]}
      """
    let graphB = """
      {"centre":"note:b","nodes":[{"key":"note:b","label":"Second","kind":"note","hop":0},
      {"key":"note:a","label":"The rain","kind":"note","hop":1}],"edges":[]}
      """
    let detailB = """
      {"key":"note:b","kind":"note","text":"Second thought","articleId":"book","createdAt":200,"canWrite":true}
      """
    var graphCallsForB = 0
    var nodeCallsForB = 0
    reader.transport = { [detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        if args["centre"] as? String == "note:b" {
          graphCallsForB += 1
          return Data(graphB.utf8)
        }
        return Data(graphA.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "note:b" {
          nodeCallsForB += 1
          return Data(detailB.utf8)
        }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }
    await model.load(reader)
    await model.waitForPrefetch()
    XCTAssertEqual(graphCallsForB, 1)
    XCTAssertEqual(nodeCallsForB, 1)

    await model.load(reader, target: .init(key: "note:b"))
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertEqual(model.detail?.text, "Second thought")
    XCTAssertEqual(graphCallsForB, 1)
    XCTAssertEqual(nodeCallsForB, 1)

    reader.owner = "reader-2"
    await model.load(reader, target: .init(key: "note:b"))
    XCTAssertEqual(graphCallsForB, 2)
    XCTAssertEqual(nodeCallsForB, 2)
    XCTAssertTrue(model.history.isEmpty)
    XCTAssertTrue(model.forwardHistory.isEmpty)
  }

  func testRapidTapDuringOptimisticLoadPreservesCommittedHistoryAndRollback() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    let graphA = """
      {"centre":"note:a","nodes":[{"key":"note:a","label":"First","kind":"note","hop":0},
      {"key":"note:b","label":"Second","kind":"note","hop":1},
      {"key":"note:c","label":"Third","kind":"note","hop":1}],"edges":[
      {"id":"ab","a":"note:a","b":"note:b","needsAi":false,"reasons":[{"type":"linked","text":"You linked these"}]},
      {"id":"ac","a":"note:a","b":"note:c","needsAi":false,"reasons":[{"type":"linked","text":"You linked these"}]}]}
      """
    let graphC = """
      {"centre":"note:c","nodes":[{"key":"note:c","label":"Third","kind":"note","hop":0},
      {"key":"note:a","label":"First","kind":"note","hop":1}],"edges":[]}
      """
    let detailC = """
      {"key":"note:c","kind":"note","text":"Third thought","articleId":"book","createdAt":300,"canWrite":true}
      """
    var failC = true
    let (bSignals, bSignal) = AsyncStream.makeStream(of: Void.self)
    var bIterator = bSignals.makeAsyncIterator()
    reader.transport = { [detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        let centre = args["centre"] as? String
        if centre == "note:b" {
          bSignal.yield()
          try await Task.sleep(for: .seconds(5))
          throw CancellationError()
        }
        if centre == "note:c" {
          let shouldFail = await MainActor.run { failC }
          if shouldFail { throw ReaderError.service }
          return Data(graphC.utf8)
        }
        return Data(graphA.utf8)
      case "ideaGraph:node":
        let key = args["key"] as? String
        if key == "note:b" {
          try await Task.sleep(for: .seconds(5))
          throw CancellationError()
        }
        if key == "note:c" {
          let shouldFail = await MainActor.run { failC }
          if shouldFail { throw ReaderError.service }
          return Data(detailC.utf8)
        }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }
    await model.load(reader)
    XCTAssertEqual(model.committedGraph?.centre, "note:a")

    let taskB = Task { await model.load(reader, target: .init(key: "note:b")) }
    _ = await bIterator.next()
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertNil(model.detail)

    taskB.cancel()
    await taskB.value
    await model.load(reader, target: .init(key: "note:c"))
    XCTAssertEqual(model.graph?.centre, "note:a")
    XCTAssertEqual(model.detail?.text, "The rain")
    XCTAssertTrue(model.history.isEmpty)

    failC = false
    let taskB2 = Task { await model.load(reader, target: .init(key: "note:b")) }
    _ = await bIterator.next()
    taskB2.cancel()
    await taskB2.value
    await model.load(reader, target: .init(key: "note:c"))
    XCTAssertEqual(model.graph?.centre, "note:c")
    XCTAssertEqual(model.committedGraph?.centre, "note:c")
    XCTAssertEqual(model.history, [.init(key: "note:a")])
    bSignal.finish()
  }

  func testEdgeTrimmingAndCollinearBlockingGeometry() {
    let segment = IdeaMapCanvas.trimmedSegment(
      from: CGPoint(x: 0, y: 0), sizeA: CGSize(width: 80, height: 60),
      to: CGPoint(x: 200, y: 0), sizeB: CGSize(width: 80, height: 60))
    XCTAssertEqual(segment.start.x, 44, accuracy: 0.01)
    XCTAssertEqual(segment.end.x, 156, accuracy: 0.01)
    XCTAssertTrue(IdeaMapCanvas.intermediateBlocked(from: 0, to: 6, occupied: [0, 3, 6]))
    XCTAssertFalse(IdeaMapCanvas.intermediateBlocked(from: 0, to: 6, occupied: [0, 6]))
    XCTAssertFalse(IdeaMapCanvas.intermediateBlocked(from: 0, to: 3, occupied: [0, 3]))
    XCTAssertTrue(IdeaMapCanvas.intermediateBlocked(from: 3, to: 11, occupied: [3, 7, 11]))
    XCTAssertFalse(IdeaMapCanvas.intermediateBlocked(from: 3, to: 11, occupied: [3, 11]))

    let colWidth = 120.0
    let cardHeight = 92.0
    for rowHeight in [cardHeight, cardHeight + 18.0] {
      func slotPoint(_ slot: Int) -> CGPoint {
        CGPoint(
          x: (Double(slot % 3) + 0.5) * colWidth,
          y: (Double(slot / 3) + 0.5) * rowHeight)
      }
      func slotSize(_ slot: Int) -> CGSize {
        CGSize(
          width: max(44, colWidth - (slot == 7 ? 6 : 14)),
          height: cardHeight - (slot == 7 ? 6 : 16))
      }
      func slotRect(_ slot: Int) -> CGRect {
        let centre = slotPoint(slot)
        let size = slotSize(slot)
        return CGRect(
          x: centre.x - size.width / 2, y: centre.y - size.height / 2,
          width: size.width, height: size.height)
      }
      let allRects = (0..<15).map(slotRect)
      for (a, b) in [(0, 6), (4, 10), (6, 8), (3, 5), (3, 11), (5, 9), (2, 6), (0, 8)] {
        let route = IdeaMapCanvas.detourPoints(
          from: a, to: b,
          pointA: slotPoint(a), sizeA: slotSize(a),
          pointB: slotPoint(b), sizeB: slotSize(b),
          columnWidth: colWidth, rowHeight: rowHeight,
          topRow: 0, verticalOffset: 0)
        let samples = IdeaMapCanvas.sampledRoundedPoints(through: route)
        XCTAssertGreaterThan(samples.count, 10)
        for sample in samples {
          for (slot, rect) in allRects.enumerated() {
            XCTAssertFalse(
              rect.contains(sample),
              "Detour \(a)->\(b) at rowHeight \(rowHeight) intersected slot \(slot) at \(sample)")
          }
        }
      }
    }
  }

  func testOptimisticGraphCapsFirstRingAndSlotsNeverOverlap() {
    let nodes = (0..<12).map { index in
      IdeaGraph.Node(
        key: "note:\(index)", kind: "note", label: "Note \(index)", via: nil,
        hop: index == 0 ? 0 : 1)
    }
    let edges = (1..<12).map { index in
      IdeaGraph.Edge(
        id: "e\(index)", a: "note:1", b: "note:\(index)", reasons: [], needsAi: false)
    }
    let graph = IdeaGraph(centre: "note:0", nodes: nodes, edges: edges)
    let promoted = IdeaMapModel.optimisticGraph(from: graph, promoting: .init(key: "note:1"))
    XCTAssertEqual(promoted.centre, "note:1")
    XCTAssertLessThanOrEqual(promoted.nodes.filter { $0.hop == 1 }.count, 7)
    XCTAssertEqual(Set(promoted.slots.values).count, promoted.nodes.count)
  }

  func testWarmPrefetchArmsRingOneAndTwoLeavesWithCompleteGraphsAndRowSpan() async throws {
    let reader = AccountReader()
    reader.owner = "reader-1"
    let model = IdeaMapModel(prefetchNeighbors: true)
    let graphA = """
      {"centre":"note:a","nodes":[
        {"key":"note:a","label":"Root","kind":"note","hop":0},
        {"key":"note:b","label":"Ring 1","kind":"note","hop":1},
        {"key":"note:c","label":"Ring 2","kind":"note","hop":2}
      ],"edges":[
        {"id":"ab","a":"note:a","b":"note:b","needsAi":false,"reasons":[]},
        {"id":"bc","a":"note:b","b":"note:c","needsAi":false,"reasons":[]}
      ]}
      """
    let detailA = """
      {"key":"note:a","kind":"note","text":"Root detail","articleId":"art","createdAt":1,"canWrite":true}
      """
    let warmPayload = """
      [
        {
          "key":"note:b",
          "graph":{"centre":"note:b","nodes":[
            {"key":"note:b","label":"Ring 1","kind":"note","hop":0},
            {"key":"note:a","label":"Root","kind":"note","hop":1},
            {"key":"note:d","label":"Semantic","kind":"note","hop":1}
          ],"edges":[{"id":"bd","a":"note:b","b":"note:d","needsAi":true,"reasons":[]}]},
          "detail":{"key":"note:b","kind":"note","text":"Armed Ring 1 detail","articleId":"art","createdAt":2,"canWrite":true},
          "hints":[{"key":"note:d"}]
        },
        {
          "key":"note:c",
          "graph":{"centre":"note:c","nodes":[
            {"key":"note:c","label":"Ring 2","kind":"note","hop":0},
            {"key":"note:b","label":"Ring 1","kind":"note","hop":1}
          ],"edges":[{"id":"cb","a":"note:c","b":"note:b","needsAi":false,"reasons":[]}]},
          "detail":{"key":"note:c","kind":"note","text":"Armed Ring 2 detail","articleId":"art","createdAt":3,"canWrite":true},
          "hints":[]
        }
      ]
      """
    var warmBatches = [[String]]()
    var liveCallsAfterWarm = 0
    var counting = false
    reader.transport = { [graphA, detailA, warmPayload] _, path, args in
      if counting && path != "actions/ideaNeighbours:warm" {
        liveCallsAfterWarm += 1
      }
      switch path {
      case "ideaGraph:graph": return Data(graphA.utf8)
      case "ideaGraph:node": return Data(detailA.utf8)
      case "actions/ideaNeighbours:similar": return Data("[]".utf8)
      case "actions/ideaNeighbours:warm":
        let targets = (args["targets"] as? [[String: Any]] ?? []).compactMap { $0["key"] as? String }
        warmBatches.append(targets)
        if targets.contains("note:b") || targets.contains("note:c") {
          return Data(warmPayload.utf8)
        }
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    await model.waitForPrefetch()
    XCTAssertEqual(warmBatches.first, ["note:b", "note:c"])
    XCTAssertGreaterThanOrEqual(model.graph?.rowSpan ?? 0, 1)

    counting = true
    await model.load(reader, target: .init(key: "note:c"))
    XCTAssertEqual(liveCallsAfterWarm, 0)
    XCTAssertEqual(model.graph?.centre, "note:c")
    XCTAssertEqual(model.detail?.text, "Armed Ring 2 detail")

    await model.load(reader, target: .init(key: "note:b"))
    XCTAssertEqual(liveCallsAfterWarm, 0)
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertEqual(model.graph?.nodes.map(\.key).contains("note:d"), true)
    XCTAssertEqual(model.detail?.text, "Armed Ring 1 detail")
  }

  func testTravelOffsetReflectsDirectionBetweenSlots() {
    let fromRight = IdeaMapCanvas.travelOffset(from: 8, to: 7)
    XCTAssertEqual(fromRight.width, -44, accuracy: 0.01)
    XCTAssertEqual(fromRight.height, 0, accuracy: 0.01)

    let fromAbove = IdeaMapCanvas.travelOffset(from: 4, to: 7)
    XCTAssertEqual(fromAbove.width, 0, accuracy: 0.01)
    XCTAssertEqual(fromAbove.height, 44, accuracy: 0.01)

    let fromTopRight = IdeaMapCanvas.travelOffset(from: 5, to: 7)
    XCTAssertLessThan(fromTopRight.width, 0)
    XCTAssertGreaterThan(fromTopRight.height, 0)

    let fromFarCorner = IdeaMapCanvas.travelOffset(from: 2, to: 7)
    XCTAssertEqual(hypot(fromFarCorner.width, fromFarCorner.height), 64, accuracy: 0.01)

    XCTAssertEqual(IdeaMapCanvas.travelOffset(from: nil, to: 7), .zero)
    XCTAssertEqual(IdeaMapCanvas.travelOffset(from: 7, to: 7), .zero)
  }

  func testCancelledOptimisticLoadRestoresCommittedGraphAndDetail() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    let graphA = """
      {"centre":"note:a","nodes":[{"key":"note:a","label":"First","kind":"note","hop":0},
      {"key":"note:b","label":"Second","kind":"note","hop":1}],"edges":[
      {"id":"ab","a":"note:a","b":"note:b","needsAi":false,"reasons":[]}]}
      """
    let (started, signal) = AsyncStream.makeStream(of: Void.self)
    var iterator = started.makeAsyncIterator()
    reader.transport = { [detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        if args["centre"] as? String == "note:b" {
          signal.yield()
          try await Task.sleep(for: .seconds(5))
          throw CancellationError()
        }
        return Data(graphA.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "note:b" {
          try await Task.sleep(for: .seconds(5))
          throw CancellationError()
        }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    XCTAssertEqual(model.committedGraph?.centre, "note:a")

    let taskB = Task { await model.load(reader, target: .init(key: "note:b")) }
    _ = await iterator.next()
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertNil(model.detail)

    taskB.cancel()
    await taskB.value
    XCTAssertEqual(model.graph?.centre, "note:a")
    XCTAssertEqual(model.detail?.text, "The rain")
    XCTAssertFalse(model.refreshing)
    XCTAssertFalse(model.loading)
    signal.finish()
  }

  func testUncachedTapQueriesGraphAndDetailWithoutWaitingOnWarm() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel(prefetchNeighbors: false)
    let graphB = """
      {"centre":"note:b","nodes":[{"key":"note:b","label":"Second","kind":"note","hop":0}],"edges":[]}
      """
    let detailB = """
      {"key":"note:b","kind":"note","text":"Second detail","articleId":"book","createdAt":200,"canWrite":true}
      """
    var warmCalls = 0
    reader.transport = { [base, detail] _, path, args in
      switch path {
      case "actions/ideaNeighbours:warm":
        warmCalls += 1
        throw ReaderError.service
      case "ideaGraph:graph":
        if args["centre"] as? String == "note:b" { return Data(graphB.utf8) }
        return Data(base.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "note:b" { return Data(detailB.utf8) }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    await model.load(reader, target: .init(key: "note:b"))
    XCTAssertEqual(warmCalls, 0)
    XCTAssertEqual(model.graph?.centre, "note:b")
    XCTAssertEqual(model.detail?.text, "Second detail")
  }

  func testMissingIdeaNoticeIsNonRetryablePrunesLeafAndClearsEmptyMap() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    let graphWithDeleted = """
      {"centre":"note:a","nodes":[
        {"key":"note:a","label":"First","kind":"note","hop":0},
        {"key":"note:deleted","label":"Gone","kind":"note","hop":1}
      ],"edges":[
        {"id":"ad","a":"note:a","b":"note:deleted","needsAi":false,"reasons":[]}
      ]}
      """
    let emptyGraph = """
      {"centre":null,"nodes":[],"edges":[]}
      """
    var returnEmpty = false
    reader.transport = { [detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        if await MainActor.run(body: { returnEmpty }) {
          return Data(emptyGraph.utf8)
        }
        return Data(graphWithDeleted.utf8)
      case "ideaGraph:node":
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    await model.load(reader, target: .init(key: "note:deleted"))
    XCTAssertEqual(model.graph?.centre, "note:a")
    XCTAssertEqual(model.graph?.nodes.map(\.key), ["note:a"])
    XCTAssertEqual(model.graph?.edges.count, 0)
    XCTAssertTrue(model.dirty)
    XCTAssertNotNil(model.issue)
    XCTAssertFalse(model.issueRetryable)

    returnEmpty = true
    await model.load(reader, target: .init(key: "note:a"), forceRefresh: true)
    XCTAssertNil(model.graph?.centre)
    XCTAssertEqual(model.graph?.nodes.isEmpty, true)
    XCTAssertNil(model.committedGraph?.centre)
    XCTAssertNil(model.detail)
    XCTAssertNotNil(model.issue)
    XCTAssertFalse(model.issueRetryable)
  }

  func testFallbackDetailFailureStaysRetryableAndReloadsReplacementCentre() async {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    let graphC = """
      {"centre":"note:c","nodes":[{"key":"note:c","label":"Fallback","kind":"note","hop":0}],"edges":[]}
      """
    let detailC = """
      {"key":"note:c","kind":"note","text":"Fallback detail","articleId":"book","createdAt":300,"canWrite":true}
      """
    var failFallbackDetail = true
    var requestedCentres = [String?]()
    reader.transport = { [base, detail] _, path, args in
      switch path {
      case "ideaGraph:graph":
        let centre = args["centre"] as? String
        await MainActor.run { requestedCentres.append(centre) }
        if centre == "note:a" || centre == "note:c" { return Data(graphC.utf8) }
        return Data(base.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "note:c" {
          if await MainActor.run(body: { failFallbackDetail }) {
            throw ReaderError.service
          }
          return Data(detailC.utf8)
        }
        return Data(detail.utf8)
      case "actions/ideaNeighbours:similar":
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    await model.load(reader, target: .init(key: "note:a"), forceRefresh: true)
    XCTAssertEqual(model.graph?.centre, "note:c")
    XCTAssertNil(model.detail)
    XCTAssertTrue(model.issueRetryable)
    XCTAssertTrue(model.dirty)

    failFallbackDetail = false
    await model.retry(reader)
    XCTAssertEqual(requestedCentres.last, "note:c")
    XCTAssertEqual(model.graph?.centre, "note:c")
    XCTAssertEqual(model.detail?.text, "Fallback detail")
    XCTAssertNil(model.issue)
  }

  func testSingleNodeBaseDoesNotCollapseMapWhileSemanticNeighboursHydrate() async throws {
    let reader = AccountReader()
    reader.owner = "reader"
    let model = IdeaMapModel()
    let graphA = """
      {"centre":"vault:a.md","nodes":[
        {"key":"vault:a.md","label":"Prayer","kind":"vault","hop":0,"via":"c1"},
        {"key":"vault:b.md","label":"Screwtape","kind":"vault","hop":1,"via":"c2"}
      ],"edges":[
        {"id":"ab","a":"vault:a.md","b":"vault:b.md","needsAi":true,"reasons":[]}
      ]}
      """
    let baseB = """
      {"centre":"vault:b.md","nodes":[
        {"key":"vault:b.md","label":"Screwtape","kind":"vault","hop":0,"via":"c2"}
      ],"edges":[]}
      """
    let expandedB = """
      {"centre":"vault:b.md","nodes":[
        {"key":"vault:b.md","label":"Screwtape","kind":"vault","hop":0,"via":"c2"},
        {"key":"vault:c.md","label":"Problem of Pain","kind":"vault","hop":1,"via":"c3"}
      ],"edges":[
        {"id":"bc","a":"vault:b.md","b":"vault:c.md","needsAi":true,"reasons":[]}
      ]}
      """
    let detailA = """
      {"key":"vault:a.md","kind":"vault","text":"Prayer text","createdAt":100,"canWrite":false}
      """
    let detailB = """
      {"key":"vault:b.md","kind":"vault","text":"Screwtape text","createdAt":200,"canWrite":false}
      """
    let (similarStarted, signalStarted) = AsyncStream.makeStream(of: Void.self)
    var startedIter = similarStarted.makeAsyncIterator()
    let (releaseSimilar, signalRelease) = AsyncStream.makeStream(of: Void.self)
    var releaseIter = releaseSimilar.makeAsyncIterator()

    reader.transport = { _, path, args in
      switch path {
      case "ideaGraph:graph":
        if args["centre"] as? String == "vault:b.md" {
          if args["similar"] != nil { return Data(expandedB.utf8) }
          return Data(baseB.utf8)
        }
        return Data(graphA.utf8)
      case "ideaGraph:node":
        if args["key"] as? String == "vault:b.md" { return Data(detailB.utf8) }
        return Data(detailA.utf8)
      case "actions/ideaNeighbours:similar":
        if args["key"] as? String == "vault:b.md" {
          signalStarted.yield()
          _ = await releaseIter.next()
          return Data(#"[{"key":"vault:c.md","via":"c3"}]"#.utf8)
        }
        return Data("[]".utf8)
      default: throw ReaderError.service
      }
    }

    await model.load(reader)
    XCTAssertEqual(model.graph?.nodes.count, 2)

    let nav = Task {
      await model.load(reader, target: .init(key: "vault:b.md", via: "c2"))
    }
    _ = await startedIter.next()

    XCTAssertEqual(model.graph?.centre, "vault:b.md")
    XCTAssertEqual(model.graph?.nodes.count, 2)
    XCTAssertEqual(model.detail?.text, "Screwtape text")
    XCTAssertTrue(model.refreshing)

    signalRelease.yield()
    await nav.value

    XCTAssertEqual(model.graph?.centre, "vault:b.md")
    XCTAssertEqual(model.graph?.nodes.map(\.key), ["vault:b.md", "vault:c.md"])
    XCTAssertFalse(model.refreshing)
    signalStarted.finish()
    signalRelease.finish()
  }
}
