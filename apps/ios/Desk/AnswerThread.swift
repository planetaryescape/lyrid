import Foundation

struct AnswerThread: Codable, Equatable, Identifiable {
  enum Mode: String, Codable {
    case explain, simplify, define, ask, article

    var label: String {
      switch self {
      case .explain: "Explain"
      case .simplify: "Simplify"
      case .define: "Define"
      case .ask: "Ask"
      case .article: "Ask the article"
      }
    }
  }

  struct Turn: Codable, Equatable {
    let role: String
    let content: String
    var fields: [String: Any] { ["role": role, "content": content] }
    static func reader(_ text: String) -> Turn { Turn(role: "user", content: text) }
    static func answer(_ text: String) -> Turn { Turn(role: "assistant", content: text) }
    var answers: Bool { role == "assistant" }
  }

  var id = UUID().uuidString.lowercased()
  var remoteID: String?
  let mode: Mode
  var annotation: MarginKind?
  var selection = ""
  var question: String?
  var asked: String?
  var paragraph: Int?
  var paragraphEnd: Int?
  var inSummary: Bool?
  var turns = [Turn]()
  var model: String?
  var modelName: String?
  var onDevice = false
  var localOnly: Bool?
  var planRegistration: String?
  var definitionOffset: Int?
  var kept = false
  var dirty = false
  var refused: Bool?

  var label: String { annotation?.label ?? mode.label }
  var source: String { annotation == nil ? "Marginalia’s answer" : "Marginalia’s note" }
  var copiesNote: Bool { annotation != nil && turns.count < 2 }
  var title: String { question ?? (mode == .define ? selection : label) }
  var preview: String { turns.last(where: \.answers).map { AnswerText.plain($0.content) } ?? "" }
  var transcript: String {
    turns.filter(\.answers).map { $0.content.trimmed }.joined(separator: "\n\n")
  }
}

struct AnswerOptions: Equatable {
  enum Length: String, CaseIterable { case brief, standard, detailed }
  enum Level: String, CaseIterable { case plain, balanced, expert }
  enum Depth: String, CaseIterable { case quick, deep }
  enum Web: String, CaseIterable {
    case off, deep, always
    var label: String {
      switch self {
      case .off: "Never"
      case .deep: "Deep answers"
      case .always: "Always"
      }
    }
  }

  static let lengthKey = "answerLength"
  static let levelKey = "answerLevel"
  static let depthKey = "answerDepth"
  static let webKey = "answerWeb"

  var length = Length.standard
  var level = Level.balanced
  var depth = Depth.quick
  var web = Web.deep

  init(_ store: UserDefaults = .standard) {
    length = store.string(forKey: Self.lengthKey).flatMap(Length.init) ?? length
    level = store.string(forKey: Self.levelKey).flatMap(Level.init) ?? level
    depth = store.string(forKey: Self.depthKey).flatMap(Depth.init) ?? depth
    web = store.string(forKey: Self.webKey).flatMap(Web.init) ?? web
  }

  var searches: Bool { web == .always || web == .deep && depth == .deep }
}

extension AnswerThread {
  static let memory = 30

  func request(_ story: Story, history: [Turn], options: AnswerOptions) -> [String: Any] {
    var args = story.sync?.scope ?? [:]
    args["mode"] = mode.rawValue
    args["title"] = story.title.clipped(to: 500)
    args["selection"] = DefinitionContext.window(selection, around: 0, limit: 4000).0
    args["paragraphIndex"] = paragraph.map { story.shared($0) as Any } ?? NSNull()
    args["paragraphs"] = inSummary == true ? [String]() : story.sharedLines
    if let paragraphEnd { args["paragraphEnd"] = story.shared(paragraphEnd) }
    if inSummary == true { args["summaryDefinition"] = true }
    if let question { args["question"] = question.clipped(to: 2000) }
    args["history"] = history.suffix(Self.memory).map {
      ["role": $0.role, "content": $0.content.clipped(to: 12_000)]
    }
    args["length"] = options.length.rawValue
    args["level"] = options.level.rawValue
    args["depth"] = options.depth.rawValue
    args["web"] = options.searches
    return args
  }

  func allowsDevice(for history: [Turn]) -> Bool {
    !kept || onDevice || history.count >= turns.count
  }

  func localPrompt(_ story: Story, history: [Turn]) -> String {
    let asked =
      history.last(where: { !$0.answers })?.content ?? question
      ?? (mode == .explain
        ? "Explain the selected passage in plain language."
        : mode == .define
          ? "Define “\(selection)” as it is used here."
          : "Rewrite the selected passage in simpler words.")
    let before = history.suffix(6).dropLast(history.last?.answers == false ? 1 : 0).map {
      ($0.answers ? "Answer: " : "Reader: ") + $0.content.prefix(430)
    }.joined(separator: "\n")
    let clue = [
      "which verb", "what verb", "which word", "what word", "which phrase", "what phrase",
      "what clue",
    ]
    .contains { asked.localizedCaseInsensitiveContains($0) }
    let context: String
    if mode == .define, let paragraph, let definitionOffset,
      let definition = DefinitionContext(
        story: story, paragraph: paragraph, selection: selection, offset: definitionOffset)
    {
      context = definition.markedSentence
    } else if clue, let paragraph, story.paragraphs.indices.contains(paragraph) {
      context = Insights.wordClues(
        in: story.paragraphs[paragraph], selection: selection, question: asked)
    } else if let paragraph, story.paragraphs.indices.contains(paragraph) {
      context = Insights.passage(story.paragraphs, at: paragraph)
    } else if inSummary == true {
      context = story.argument?.words ?? story.title
    } else {
      context = Insights.excerpts(story.paragraphs, question: asked)
    }
    return [
      !clue && !before.isEmpty ? "Earlier conversation:\n" + before : "",
      "Text:\n" + context,
      selection.isEmpty ? "" : "Selected words:\n" + selection.prefix(1600),
      "Reader’s question:\n" + asked.prefix(2000),
    ].filter { !$0.isEmpty }.joined(separator: "\n\n")
  }

  func planPrompt(_ story: Story, history: [Turn], options: AnswerOptions) -> String {
    let instructions =
      "Answer length: \(options.length.rawValue). Reading level: \(options.level.rawValue). Depth: \(options.depth.rawValue)."
    let passage: String
    if let start = paragraph, let end = paragraphEnd, start < end, start >= 0,
      end < story.paragraphs.count
    {
      passage =
        "Selected passage:\n"
        + story.paragraphs[start...end].joined(separator: "\n").clipped(to: 14_000)
    } else {
      passage = ""
    }
    let context = localPrompt(story, history: history)
    return [instructions, story.title, passage, context].filter { !$0.isEmpty }.joined(
      separator: "\n\n")
  }

  func onDevice(_ story: Story, history: [Turn]) async throws -> String {
    try await Insights.localAnswer(
      instructions: Insights.instructions, input: localPrompt(story, history: history)
    ).text
  }
}

extension Story {
  func threads(at index: Int) -> [AnswerThread] {
    (threads ?? []).filter { $0.mode != .article && $0.paragraph == index }
  }

  func threads(beside index: Int) -> [AnswerThread] {
    threads(at: index).filter { remark(copiedBy: $0) == nil }
  }

  func remark(copiedBy thread: AnswerThread) -> Annotation? {
    guard thread.copiesNote else { return nil }
    return remarks?.first { $0.id == thread.annotation?.id }
  }

  func keeps(_ remark: Annotation) -> Bool {
    keptThreads.contains { $0.annotation?.id == remark.id }
  }

  var conversations: [AnswerThread] {
    (threads ?? []).filter { $0.mode == .article || $0.paragraph == nil }
  }

  var keptThreads: [AnswerThread] { (threads ?? []).filter(\.kept) }

  mutating func put(_ thread: AnswerThread) {
    var all = threads ?? []
    if let index = all.firstIndex(where: { $0.id == thread.id }) {
      all[index] = thread
    } else {
      all.append(thread)
    }
    threads = all
  }

  mutating func drop(_ thread: AnswerThread) {
    threads?.removeAll { $0.id == thread.id }
    guard let remote = thread.remoteID else { return }
    let dropped = sync?.droppedThreads ?? []
    sync?.droppedThreads = dropped + [remote]
  }

  mutating func tidyThreads(keeping limit: Int = 20) {
    let loose = (threads ?? []).filter { !$0.kept && $0.remoteID == nil }
    let empty = loose.filter { $0.turns.isEmpty && $0.question == nil }.map(\.id)
    let rest = loose.filter { !$0.turns.isEmpty || $0.question != nil }
    let gone = Set(empty + rest.dropLast(limit).map(\.id))
    threads?.removeAll { gone.contains($0.id) }
  }

  var sharedLines: [String] {
    guard let indices = pageSource?.nativeIndices, !indices.isEmpty else { return paragraphs }
    var lines = Array(repeating: "", count: indices.count)
    for (index, text) in paragraphs.enumerated() {
      let place = shared(index)
      guard lines.indices.contains(place) else { continue }
      lines[place] += (lines[place].isEmpty ? "" : "\n") + text
    }
    return lines
  }
}
