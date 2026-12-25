import Foundation

struct StoryFeed: Codable, Equatable {
  let _id: String
  let title: String
  let isActive: Bool
}

struct MarginState: Codable, Equatable {
  let status: String
  var reason: String?

  var waiting: Bool { status == "pending" }
  var unwritten: Bool { status == "deferred" || status == "failed" }
}

struct ReflectionPrompts: Codable, Equatable {
  let _id: String
  let strongestPoint: String
  let weakestAssumption: String
  let credibleCounterview: String
  let questionForYou: String
  var userResponse: String?
}

extension Closing {
  init?(_ prompts: ReflectionPrompts?) {
    guard let prompts else { return nil }
    self.init(
      form: .argument, strongest: prompts.strongestPoint, weakest: prompts.weakestAssumption,
      counterview: prompts.credibleCounterview, question: prompts.questionForYou)
  }
}

struct Argument: Codable, Equatable {
  struct Idea: Codable, Equatable, Identifiable {
    let id: String
    let label: String
    let detail: String
    let role: String
    let paragraphs: [Int]
  }
  struct Link: Codable, Equatable {
    let from: String
    let to: String
    let relation: String
  }
  struct Claim: Codable, Equatable {
    let text: String
    let paragraphs: [Int]
  }

  let _id: String
  let gist: String
  var thesis: String?
  var ideas: [Idea]?
  var links: [Link]?
  var flow: String?
  var claims: [Claim]?
  var modelName: String?

  var words: String {
    ([thesis, gist, flow].compactMap { $0 } + (ideas ?? []).flatMap { [$0.label, $0.detail] }
      + (claims ?? []).map(\.text)).joined(separator: "\n")
  }
}

struct Found<Value: Decodable>: Decodable {
  let value: Value?

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    value = container.decodeNil() ? nil : try container.decode(Value.self)
  }
}

extension AccountReader {
  private struct Topic: Decodable { let name: String }

  func settle(_ ids: [UUID]) {
    let owner = owner
    Task {
      for id in ids {
        guard owner != nil, self.owner == owner else { return }
        if library?.stories.first(where: { $0.id == id })?.sync?.noteRows == nil {
          try? await reconcile(id, refresh: true)
        }
        await enrich(id)
        if let story = library?.stories.first(where: { $0.id == id }) {
          await PictureShelf.shared.keep(story)
        }
      }
    }
  }

  func enrich(_ id: UUID) async {
    guard let owner, let start = library?.stories.first(where: { $0.id == id }),
      start.accountID == owner, let sync = start.sync
    else { return }
    let article = ["articleId": sync.article]
    let argument: Found<Argument>? = try? await query("summaries:getByArticle", article)
    let topics: [Topic]? = try? await query("tags:forArticle", article)
    let prompts: Found<ReflectionPrompts>? = try? await query("reflections:getByArticle", article)
    guard self.owner == owner, !Task.isCancelled, let library else { return }
    await library.waitUntilNotScrolling()
    guard self.owner == owner, !Task.isCancelled,
      let index = library.stories.firstIndex(where: { $0.id == id })
    else { return }
    let before = library.stories[index]
    var updated = before
    if let argument { updated.argument = argument.value }
    if let topics { updated.topics = topics.map(\.name) }
    if let prompts {
      updated.prompts = prompts.value
      if let written = prompts.value?.userResponse, before.response == before.sync?.response {
        updated.response = written
        updated.sync?.response = written
      } else if prompts.value != nil, prompts.value?.userResponse == nil {
        updated.sync?.response = nil
      }
    }
    guard updated != before else { return }
    library.stories[index] = updated
    do {
      try await library.persistAside()
      library.onSave?()
    } catch { library.message = error.plain }
  }
}
