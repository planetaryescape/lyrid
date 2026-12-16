import Foundation
import Observation

struct IdeaGraph: Decodable {
  struct Reference: Codable, Equatable, Hashable {
    let key: String
    var via: String?

    var arguments: [String: String] {
      var values = ["key": key]
      values["via"] = via
      return values
    }
  }

  struct Node: Decodable, Identifiable {
    let key: String
    let kind: String
    let label: String
    let via: String?
    let hop: Int?
    var id: String { key }
    var reference: Reference { Reference(key: key, via: via) }

    static let kinds = ["note", "highlight", "answer", "vault", "article"]
    var title: String { Self.title(kind) }
    var symbol: String { Self.symbol(kind) }

    static func title(_ kind: String) -> String {
      switch kind {
      case "note": "Your note"
      case "highlight": "Your highlight"
      case "answer": "Marginalia’s answer, kept"
      case "vault": "From your vault"
      case "article": "Article"
      default: "Idea"
      }
    }

    static func symbol(_ kind: String) -> String {
      switch kind {
      case "note": "pencil.line"
      case "highlight": "highlighter"
      case "answer": "text.bubble"
      case "vault": "archivebox"
      default: "book.pages"
      }
    }
  }

  struct Detail: Decodable {
    let key: String
    let kind: String
    let text: String
    let quote: String?
    let prompt: String?
    let filePath: String?
    let articleId: String?
    let articleTitle: String?
    let canWrite: Bool
    let createdAt: Double

    @MainActor func place(using reader: AccountReader) async throws -> Notebook.Place {
      guard let articleId else { throw ReaderError.empty }
      let id = String(key.dropFirst(kind.count + 1))
      if kind == "answer" {
        struct Anchor: Decodable {
          let articleId: String
          let selection: String
          let paragraphIndex: Int?
          let unitIndex: Int?
        }
        let answer: Anchor? = try await reader.query("companionThreads:getBody", ["threadId": id])
        guard let answer, answer.articleId == articleId else { throw ReaderError.changed }
        return Notebook.Place(
          article: articleId, quote: answer.selection,
          paragraph: answer.paragraphIndex, unit: answer.unitIndex, answer: id)
      }
      if kind == "note" {
        let note: Notebook.Note? = try await reader.query(
          "userNotes:getPreviewById", ["noteId": id])
        guard let note, note.articleId == articleId else { throw ReaderError.changed }
        return Notebook.Place(
          article: articleId, quote: quote ?? "", unit: note.unitIndex, note: id)
      }
      if kind == "highlight" {
        let marks: [Notebook.Mark] = try await reader.query(
          "highlights:listByArticle", ["articleId": articleId])
        guard let mark = marks.first(where: { $0.id == id && $0.articleId == articleId }) else {
          throw ReaderError.changed
        }
        return Notebook.Item.mark(mark).place
      }
      return Notebook.Place(article: articleId)
    }
  }

  struct Reason: Decodable {
    let type: String
    let text: String
  }

  struct Explanation: Decodable {
    let reason: String?
    let reasons: [Reason]?
    var text: String? { reason ?? reasons?.map(\.text).joined(separator: "\n") }
  }

  struct Edge: Decodable, Identifiable {
    let id: String
    let a: String
    let b: String
    let reasons: [Reason]
    let needsAi: Bool
    var linked: Bool { reasons.contains { $0.type == "linked" } }

    func joins(_ first: String, _ second: String) -> Bool {
      (a == first && b == second) || (a == second && b == first)
    }
  }

  let centre: String?
  let nodes: [Node]
  let edges: [Edge]
  var current: Node? { nodes.first { $0.key == centre } }

  func node(_ key: String) -> Node? { nodes.first { $0.key == key } }

  func explanationArguments(_ edge: Edge) -> [String: String] {
    var args = ["a": edge.a, "b": edge.b]
    args["aVia"] = node(edge.a)?.via
    args["bVia"] = node(edge.b)?.via
    return args
  }
}

@Observable @MainActor final class IdeaMapModel {
  struct WarmedLeaf: Decodable {
    let key: String
    let via: String?
    let graph: IdeaGraph
    let detail: IdeaGraph.Detail
    let hints: [IdeaGraph.Reference]
  }

  private struct CachedView {
    var graph: IdeaGraph
    var detail: IdeaGraph.Detail
    var hints: [IdeaGraph.Reference]
    var complete: Bool
    var cachedAt: Date
  }

  private static let maxCachedViews = 64
  private static let cacheTTL: TimeInterval = 180
  private static let firstRingLimit = 7
  private static let warmBatchSize = 4
  private static let maxWarmLeaves = 14

  private(set) var graph: IdeaGraph?
  private(set) var detail: IdeaGraph.Detail?
  private(set) var committedGraph: IdeaGraph?
  private(set) var committedDetail: IdeaGraph.Detail?
  private(set) var loading = false
  private(set) var refreshing = false
  private(set) var dirty = false
  private(set) var issue: String?
  private(set) var issueRetryable = true
  private(set) var history = [IdeaGraph.Reference]()
  private(set) var forwardHistory = [IdeaGraph.Reference]()
  private var request = 0
  private var failedTarget: IdeaGraph.Reference?
  private var failedPin: String?
  private var failedBack = false
  private var failedForward = false
  private var hints = [IdeaGraph.Reference]()
  private var cacheOwner: String?
  private var cache = [IdeaGraph.Reference: CachedView]()
  private var cacheOrder = [IdeaGraph.Reference]()
  @ObservationIgnored private var prefetchTask: Task<Void, Never>?
  @ObservationIgnored private let prefetchNeighbors: Bool

  init(prefetchNeighbors: Bool = false) {
    self.prefetchNeighbors = prefetchNeighbors
  }

  func invalidateCache() {
    cancelBackgroundWork()
    cache.removeAll()
    cacheOrder.removeAll()
  }

  func markDirty() {
    dirty = true
    invalidateCache()
  }

  func cancelBackgroundWork() {
    prefetchTask?.cancel()
    prefetchTask = nil
  }

  func waitForPrefetch() async {
    await prefetchTask?.value
  }

  func revalidate(_ reader: AccountReader) async {
    guard dirty || committedGraph == nil else { return }
    dirty = false
    await load(reader, target: committedGraph?.current?.reference, forceRefresh: true)
  }

  func back(_ reader: AccountReader) async {
    guard let target = history.last else { return }
    await load(reader, target: target, goingBack: true)
  }

  func forward(_ reader: AccountReader) async {
    guard let target = forwardHistory.last else { return }
    await load(reader, target: target, goingForward: true)
  }

  func retry(_ reader: AccountReader) async {
    await load(
      reader, target: failedTarget, pin: failedPin, goingBack: failedBack,
      goingForward: failedForward)
  }

  func load(
    _ reader: AccountReader, target: IdeaGraph.Reference? = nil, pin: String? = nil,
    goingBack: Bool = false, goingForward: Bool = false, forceRefresh: Bool = false
  ) async {
    cancelBackgroundWork()
    let owner = reader.owner
    if cacheOwner != owner {
      resetForAccountChange(owner)
    }
    if pin != nil || forceRefresh {
      invalidateCache()
      dirty = false
    }

    request += 1
    let ticket = request
    issue = nil
    issueRetryable = true
    func active() -> Bool { !Task.isCancelled && request == ticket && reader.owner == owner }

    let previousGraph = committedGraph
    let previousDetail = committedDetail
    let previousHints = hints

    if pin == nil, !forceRefresh, let target, let cached = cachedView(for: target) {
      applyHistory(
        next: cached.graph.current?.reference, priorOverride: previousGraph?.current?.reference,
        goingBack: goingBack, goingForward: goingForward)
      let holdPlaceholder =
        !cached.complete && cached.graph.nodes.count <= 1
        && previousGraph != nil
        && (previousGraph?.nodes.count ?? 0) > 1
        && (previousGraph?.nodes.contains(where: { $0.reference == target }) ?? false)
      if holdPlaceholder, let baseGraph = previousGraph {
        graph = Self.optimisticGraph(from: baseGraph, promoting: target)
        refreshing = true
      } else {
        graph = cached.graph
        refreshing = false
      }
      detail = cached.detail
      committedGraph = cached.graph
      committedDetail = cached.detail
      hints = cached.hints
      loading = false
      if cached.complete {
        schedulePrefetch(reader, for: cached.graph, owner: owner)
        return
      }
      await hydrateSimilar(
        reader, base: cached.graph, detail: cached.detail, target: target, owner: owner,
        ticket: ticket, holdingPlaceholder: holdPlaceholder)
      return
    }

    let isColdLoad = previousGraph == nil

    if isColdLoad {
      loading = true
    } else {
      refreshing = true
      let visualGraph =
        (graph?.centre == previousGraph?.centre
          && (graph?.nodes.count ?? 0) > (previousGraph?.nodes.count ?? 0))
        ? graph : previousGraph
      if pin == nil, !forceRefresh, let target, let baseGraph = visualGraph,
        baseGraph.nodes.contains(where: { $0.reference == target })
      {
        graph = Self.optimisticGraph(from: baseGraph, promoting: target)
        detail = nil
      } else {
        graph = previousGraph
        detail = previousDetail
      }
    }

    defer {
      if request == ticket {
        loading = false
        refreshing = false
        if Task.isCancelled {
          graph = committedGraph
          detail = committedDetail
        }
      }
    }

    var args = [String: Any]()
    args["centre"] = target?.key
    args["centreVia"] = target?.via
    args["pin"] = pin
    if pin != nil && previousGraph?.current?.reference == target {
      args["similar"] = previousHints.map(\.arguments)
    }

    do {
      let base: IdeaGraph
      let selected: IdeaGraph.Detail?
      let queryArgs = args
      if let target {
        async let graphRequest: IdeaGraph = reader.query("ideaGraph:graph", queryArgs)
        async let detailRequest: IdeaGraph.Detail? = reader.query(
          "ideaGraph:node", target.arguments)
        base = try await graphRequest
        guard active() else { return }
        if target.key != base.centre {
          if forceRefresh {
            if let fallback = base.current {
              do {
                let fallbackDetail: IdeaGraph.Detail? = try await reader.query(
                  "ideaGraph:node", fallback.reference.arguments)
                guard active() else {
                  if request == ticket { dirty = true }
                  return
                }
                guard let fallbackDetail, fallbackDetail.key == fallback.key else {
                  throw ReaderError.changed
                }
                loading = false
                refreshing = false
                cache.removeValue(forKey: target)
                cacheOrder.removeAll { $0 == target }
                history.removeAll { $0 == target }
                forwardHistory.removeAll { $0 == target }
                graph = base
                detail = fallbackDetail
                committedGraph = base
                committedDetail = fallbackDetail
                issue = "That idea is no longer on your map."
                issueRetryable = false
                failedTarget = nil
                failedPin = nil
                failedBack = false
                failedForward = false
                return
              } catch {
                guard active() else {
                  if request == ticket { dirty = true }
                  return
                }
                loading = false
                refreshing = false
                cache.removeValue(forKey: target)
                cacheOrder.removeAll { $0 == target }
                history.removeAll { $0 == target }
                forwardHistory.removeAll { $0 == target }
                graph = base
                detail = nil
                committedGraph = base
                committedDetail = nil
                dirty = true
                failedTarget = fallback.reference
                failedPin = nil
                failedBack = false
                failedForward = false
                issueRetryable = true
                issue = error.blocking("Couldn’t open the map.")
                return
              }
            }
            loading = false
            refreshing = false
            cache.removeValue(forKey: target)
            cacheOrder.removeAll { $0 == target }
            history.removeAll { $0 == target }
            forwardHistory.removeAll { $0 == target }
            graph = base
            detail = nil
            committedGraph = base
            committedDetail = nil
            hints = []
            issue = "That idea is no longer on your map."
            issueRetryable = false
            failedTarget = nil
            failedPin = nil
            failedBack = false
            failedForward = false
            return
          }
          loading = false
          refreshing = false
          cache.removeValue(forKey: target)
          cacheOrder.removeAll { $0 == target }
          history.removeAll { $0 == target }
          forwardHistory.removeAll { $0 == target }
          issue = "That idea is no longer on your map."
          issueRetryable = false
          failedTarget = nil
          failedPin = nil
          failedBack = false
          failedForward = false
          if let previousGraph, previousGraph.centre != target.key {
            let pruned = IdeaGraph(
              centre: previousGraph.centre,
              nodes: previousGraph.nodes.filter { $0.key != target.key },
              edges: previousGraph.edges.filter { $0.a != target.key && $0.b != target.key })
            graph = pruned
            committedGraph = pruned
            detail = previousDetail
            committedDetail = previousDetail
            if let centreRef = pruned.current?.reference, let previousDetail {
              storeCache(
                CachedView(
                  graph: pruned, detail: previousDetail, hints: previousHints,
                  complete: false, cachedAt: .now),
                for: centreRef)
            }
            dirty = true
          } else {
            graph = previousGraph
            detail = previousDetail
          }
          return
        }
        let fetchedDetail = try await detailRequest
        guard fetchedDetail?.key == base.centre else { throw ReaderError.changed }
        selected = fetchedDetail
      } else {
        base = try await reader.query("ideaGraph:graph", args)
        guard active() else { return }
        if let node = base.current {
          selected = try await reader.query("ideaGraph:node", node.reference.arguments)
          guard selected?.key == node.key else { throw ReaderError.changed }
        } else {
          selected = nil
        }
      }
      guard active() else { return }
      applyHistory(
        next: base.current?.reference, priorOverride: previousGraph?.current?.reference,
        goingBack: goingBack, goingForward: goingForward)
      let holdPlaceholder =
        pin == nil && selected != nil && base.nodes.count <= 1
        && graph?.centre == base.centre && (graph?.nodes.count ?? 0) > 1
      if !holdPlaceholder {
        graph = base
      }
      detail = selected
      committedGraph = base
      committedDetail = selected
      guard let node = base.current else { return }
      if let selected {
        storeCache(
          CachedView(
            graph: base, detail: selected, hints: pin != nil ? previousHints : [],
            complete: pin != nil, cachedAt: .now),
          for: node.reference)
      }
      guard pin == nil else {
        schedulePrefetch(reader, for: base, owner: owner)
        return
      }
      hints = []
      loading = false
      refreshing = holdPlaceholder
      if let selected {
        await hydrateSimilar(
          reader, base: base, detail: selected, target: node.reference, owner: owner,
          ticket: ticket, holdingPlaceholder: holdPlaceholder)
      }
    } catch {
      guard active() else { return }
      if !isColdLoad {
        graph = previousGraph
        detail = previousDetail
      }
      failedTarget = (loading || refreshing) ? target : committedGraph?.current?.reference
      failedPin = pin
      failedBack = goingBack && (loading || refreshing)
      failedForward = goingForward && (loading || refreshing)
      issueRetryable = true
      issue = error.blocking(
        (loading || refreshing)
          ? "Couldn’t open the map." : "Couldn’t check for ideas with a similar meaning.")
    }
  }

  private func resetForAccountChange(_ owner: String?) {
    invalidateCache()
    cacheOwner = owner
    graph = nil
    detail = nil
    committedGraph = nil
    committedDetail = nil
    hints = []
    history = []
    forwardHistory = []
    failedTarget = nil
    failedPin = nil
    failedBack = false
    failedForward = false
    issue = nil
    issueRetryable = true
    dirty = false
  }

  private func hydrateSimilar(
    _ reader: AccountReader, base: IdeaGraph, detail: IdeaGraph.Detail,
    target: IdeaGraph.Reference, owner: String?, ticket: Int,
    holdingPlaceholder: Bool = false
  ) async {
    func active() -> Bool { !Task.isCancelled && request == ticket && reader.owner == owner }
    defer {
      if request == ticket {
        refreshing = false
        if Task.isCancelled && holdingPlaceholder {
          graph = base
          committedGraph = base
          dirty = true
        }
      }
    }
    do {
      let matches: [IdeaGraph.Reference] = try await reader.invoke(
        "action", "actions/ideaNeighbours:similar", target.arguments)
      guard active() else { return }
      guard !matches.isEmpty else {
        if holdingPlaceholder {
          graph = base
          committedGraph = base
        }
        storeCache(
          CachedView(graph: base, detail: detail, hints: [], complete: true, cachedAt: .now),
          for: target)
        schedulePrefetch(reader, for: base, owner: owner)
        return
      }
      hints = matches
      var args = [String: Any]()
      args["centre"] = target.key
      args["centreVia"] = target.via
      args["similar"] = matches.map(\.arguments)
      let expanded: IdeaGraph = try await reader.query("ideaGraph:graph", args)
      guard active(), expanded.current?.reference == target else { return }
      graph = expanded
      committedGraph = expanded
      storeCache(
        CachedView(
          graph: expanded, detail: detail, hints: matches, complete: true, cachedAt: .now),
        for: target)
      schedulePrefetch(reader, for: expanded, owner: owner)
    } catch {
      guard active() else { return }
      if holdingPlaceholder {
        graph = base
        committedGraph = base
      }
      failedTarget = committedGraph?.current?.reference
      failedPin = nil
      failedBack = false
      failedForward = false
      issueRetryable = true
      issue = error.blocking("Couldn’t check for ideas with a similar meaning.")
    }
  }

  private func applyHistory(
    next: IdeaGraph.Reference?, priorOverride: IdeaGraph.Reference? = nil, goingBack: Bool,
    goingForward: Bool
  ) {
    let prior = priorOverride ?? committedGraph?.current?.reference
    if goingBack {
      _ = history.popLast()
      if let prior, prior != next { forwardHistory.append(prior) }
    } else if goingForward {
      _ = forwardHistory.popLast()
      if let prior, prior != next { history.append(prior) }
    } else if let prior, prior != next {
      history.append(prior)
      forwardHistory.removeAll()
    }
  }

  private func warmLeaves(_ reader: AccountReader, targets: [IdeaGraph.Reference]) async throws
    -> [WarmedLeaf]
  {
    try await reader.invoke(
      "action", "actions/ideaNeighbours:warm", ["targets": targets.map(\.arguments)])
  }

  private func cachedView(for reference: IdeaGraph.Reference) -> CachedView? {
    guard let entry = cache[reference] else { return nil }
    if Date.now.timeIntervalSince(entry.cachedAt) > Self.cacheTTL {
      cache.removeValue(forKey: reference)
      cacheOrder.removeAll { $0 == reference }
      return nil
    }
    cacheOrder.removeAll { $0 == reference }
    cacheOrder.append(reference)
    return entry
  }

  private func hasCompleteCache(for reference: IdeaGraph.Reference) -> Bool {
    guard let entry = cache[reference] else { return false }
    if Date.now.timeIntervalSince(entry.cachedAt) > Self.cacheTTL {
      cache.removeValue(forKey: reference)
      cacheOrder.removeAll { $0 == reference }
      return false
    }
    return entry.complete
  }

  private func storeCache(_ entry: CachedView, for reference: IdeaGraph.Reference) {
    cache[reference] = entry
    cacheOrder.removeAll { $0 == reference }
    cacheOrder.append(reference)
    while cacheOrder.count > Self.maxCachedViews {
      let oldest = cacheOrder.removeFirst()
      cache.removeValue(forKey: oldest)
    }
  }

  private func schedulePrefetch(_ reader: AccountReader, for currentGraph: IdeaGraph, owner: String?)
  {
    cancelBackgroundWork()
    guard prefetchNeighbors, !ProcessInfo.processInfo.isLowPowerModeEnabled,
      let owner, reader.owner == owner
    else { return }
    let candidates = currentGraph.nodes
      .filter { $0.key != currentGraph.centre && !hasCompleteCache(for: $0.reference) }
      .sorted { ($0.hop ?? 2) < ($1.hop ?? 2) }
      .prefix(Self.maxWarmLeaves)
      .map(\.reference)
    guard !candidates.isEmpty else { return }
    prefetchTask = Task { [weak self] in
      for start in stride(from: 0, to: candidates.count, by: Self.warmBatchSize) {
        guard let self, !Task.isCancelled, reader.owner == owner, self.cacheOwner == owner else {
          return
        }
        let batch = Array(candidates[start..<min(start + Self.warmBatchSize, candidates.count)])
        if let warmed = try? await self.warmLeaves(reader, targets: batch), !warmed.isEmpty {
          guard !Task.isCancelled, reader.owner == owner, self.cacheOwner == owner else { return }
          for item in warmed where item.graph.centre == item.key && item.detail.key == item.key {
            let ref = IdeaGraph.Reference(key: item.key, via: item.via)
            self.storeCache(
              CachedView(
                graph: item.graph, detail: item.detail, hints: item.hints,
                complete: true, cachedAt: .now),
              for: ref)
          }
          continue
        }
        await withTaskGroup(of: (IdeaGraph.Reference, CachedView?).self) { group in
          for ref in batch {
            group.addTask { @MainActor in
              guard !Task.isCancelled, reader.owner == owner else { return (ref, nil) }
              var args = [String: Any]()
              args["centre"] = ref.key
              args["centreVia"] = ref.via
              let queryArgs = args
              async let g: IdeaGraph = reader.query("ideaGraph:graph", queryArgs)
              async let d: IdeaGraph.Detail? = reader.query("ideaGraph:node", ref.arguments)
              guard let fetchedGraph = try? await g, fetchedGraph.centre == ref.key,
                let fetchedDetail = try? await d, fetchedDetail.key == ref.key
              else { return (ref, nil) }
              return (
                ref,
                CachedView(
                  graph: fetchedGraph, detail: fetchedDetail, hints: [], complete: false,
                  cachedAt: .now)
              )
            }
          }
          for await (ref, fetched) in group {
            guard !Task.isCancelled, reader.owner == owner, self.cacheOwner == owner else {
              return
            }
            if let fetched, !self.hasCompleteCache(for: ref) {
              self.storeCache(fetched, for: ref)
            }
          }
        }
      }
    }
  }

  static func optimisticGraph(from current: IdeaGraph, promoting target: IdeaGraph.Reference)
    -> IdeaGraph
  {
    let directNeighbours = Set(
      current.edges.compactMap { edge -> String? in
        if edge.a == target.key { return edge.b }
        if edge.b == target.key { return edge.a }
        return nil
      })
    var firstRingCount = 0
    let nodes = current.nodes.map { node in
      let hop: Int
      if node.key == target.key {
        hop = 0
      } else if directNeighbours.contains(node.key) && firstRingCount < Self.firstRingLimit {
        firstRingCount += 1
        hop = 1
      } else {
        hop = 2
      }
      return IdeaGraph.Node(
        key: node.key, kind: node.kind, label: node.label, via: node.via, hop: hop)
    }
    return IdeaGraph(centre: target.key, nodes: nodes, edges: current.edges)
  }
}

extension IdeaGraph {
  func edge(between first: Node, and second: Node) -> Edge {
    edges.first { $0.joins(first.key, second.key) }
      ?? Edge(id: UUID().uuidString, a: first.key, b: second.key, reasons: [], needsAi: false)
  }

  func lists(_ edge: Edge, under node: Node) -> Bool {
    let key = edge.a == centre ? edge.b : edge.a
    return key == node.key
  }
}

enum IdeaPanel: Identifiable {
  case connection(IdeaGraph, IdeaGraph.Edge, explain: Bool = true)
  case compose(IdeaGraph.Node, String?)

  var id: String {
    switch self {
    case .connection(_, let edge, _): edge.id
    case .compose(let node, _): node.key
    }
  }
}
