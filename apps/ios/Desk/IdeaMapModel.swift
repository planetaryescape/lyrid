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
  private(set) var graph: IdeaGraph?
  private(set) var detail: IdeaGraph.Detail?
  private(set) var loading = false
  private(set) var issue: String?
  private(set) var history = [IdeaGraph.Reference]()
  private var request = 0
  private var failedTarget: IdeaGraph.Reference?
  private var failedPin: String?
  private var failedBack = false
  private var hints = [IdeaGraph.Reference]()

  func back(_ reader: AccountReader) async {
    guard let target = history.last else { return }
    await load(reader, target: target, goingBack: true)
  }

  func retry(_ reader: AccountReader) async {
    await load(reader, target: failedTarget, pin: failedPin, goingBack: failedBack)
  }

  func load(
    _ reader: AccountReader, target: IdeaGraph.Reference? = nil, pin: String? = nil,
    goingBack: Bool = false
  ) async {
    request += 1
    let ticket = request
    let owner = reader.owner
    loading = true
    issue = nil
    defer { if request == ticket { loading = false } }
    func active() -> Bool { !Task.isCancelled && request == ticket && reader.owner == owner }
    var args = [String: Any]()
    args["centre"] = target?.key
    args["centreVia"] = target?.via
    args["pin"] = pin
    if pin != nil && graph?.current?.reference == target {
      args["similar"] = hints.map(\.arguments)
    }
    do {
      let base: IdeaGraph = try await reader.query("ideaGraph:graph", args)
      guard active() else { return }
      if let target, target.key != base.centre {
        if goingBack { _ = history.popLast() }
        issue = "That idea is no longer on your map."
        failedTarget = nil
        failedPin = nil
        failedBack = false
        return
      }
      let selected: IdeaGraph.Detail?
      if let node = base.current {
        selected = try await reader.query("ideaGraph:node", node.reference.arguments)
        guard selected?.key == node.key else { throw ReaderError.changed }
      } else {
        selected = nil
      }
      guard active() else { return }
      if goingBack {
        _ = history.popLast()
      } else if let prior = graph?.current?.reference, prior != base.current?.reference {
        history.append(prior)
      }
      graph = base
      detail = selected
      guard let node = base.current, pin == nil else { return }
      hints = []
      loading = false
      let matches: [IdeaGraph.Reference] = try await reader.invoke(
        "action", "actions/ideaNeighbours:similar", node.reference.arguments)
      guard active(), !matches.isEmpty else { return }
      hints = matches
      args["centre"] = node.key
      args["centreVia"] = node.via
      args["similar"] = matches.map(\.arguments)
      let expanded: IdeaGraph = try await reader.query("ideaGraph:graph", args)
      guard active(), expanded.current?.reference == node.reference else { return }
      graph = expanded
    } catch {
      guard active() else { return }
      failedTarget = loading ? target : graph?.current?.reference
      failedPin = pin
      failedBack = goingBack && loading
      issue = error.blocking(
        loading ? "Couldn’t open the map." : "Couldn’t check for ideas with a similar meaning.")
    }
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
