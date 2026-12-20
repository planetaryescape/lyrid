import Foundation
import LiteRTLM

enum LocalModelError: Error {
  case download, expired, verification, empty, unavailable
}

actor GemmaModel {
  static let shared = GemmaModel()
  static let directory = URL.applicationSupportDirectory.appending(path: "ReadingModels")
  static let file = directory.appending(path: "gemma-4-E2B-it.litertlm")
  static let cache = URL.cachesDirectory.appending(path: "GemmaReading")
  private var engine: Engine?
  private var current: (id: UUID, task: Task<String, Error>, speculative: Bool)?
  private var running = [UUID: Task<String, Error>]()
  private var unloads = 0

  func unload() async {
    unloads += 1
    defer { unloads -= 1 }
    let work = running
    for task in work.values { task.cancel() }
    for task in work.values { _ = await task.result }
    current = nil
    engine = nil
  }

  func respond(
    instructions: String, input: String, maxTokens: Int = 320, schema: String? = nil,
    speculative: Bool = false
  ) async throws -> String {
    try Task.checkCancellation()
    guard unloads == 0 else { throw LocalModelError.unavailable }
    if speculative
      && ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    {
      throw CancellationError()
    }
    let prior = current
    if prior != nil && speculative { throw CancellationError() }
    if prior?.speculative == true { prior?.task.cancel() }
    let id = UUID()
    let task = Task(priority: speculative ? .utility : .userInitiated) {
      _ = await prior?.task.result
      try Task.checkCancellation()
      return try await generate(instructions, input, maxTokens, schema)
    }
    current = (id, task, speculative)
    running[id] = task
    defer {
      running[id] = nil
      if current?.id == id { current = nil }
    }
    return try await withTaskCancellationHandler {
      let result = try await task.value
      try Task.checkCancellation()
      return result
    } onCancel: {
      task.cancel()
    }
  }

  private func generate(_ instructions: String, _ input: String, _ limit: Int, _ schema: String?)
    async throws -> String
  {
    if engine == nil {
      try FileManager.default.createDirectory(at: Self.cache, withIntermediateDirectories: true)
      let config = try EngineConfig(
        modelPath: Self.file.path, backend: .cpu(threadCount: 4),
        maxNumTokens: 4096, cacheDir: Self.cache.path)
      let loaded = Engine(engineConfig: config)
      try await loaded.initialize()
      engine = loaded
    }
    try Task.checkCancellation()
    guard let engine else { throw LocalModelError.unavailable }
    let config = ConversationConfig(
      systemMessage: Message(instructions, role: .system),
      samplerConfig: try SamplerConfig(topK: 32, topP: 0.9, temperature: 0.25),
      thinkingConfig: ThinkingConfig(enableThinking: false),
      automaticToolCalling: false, enableResponseFormat: schema != nil)
    let conversation = try await engine.createConversation(with: config)
    let format = try schema.map { try ResponseFormat.json(schema: $0) }
    return try await withTaskCancellationHandler {
      try Task.checkCancellation()
      var result = ""
      for try await chunk in conversation.sendMessageStream(
        Message(input), maxOutputTokens: limit, responseFormat: format)
      {
        try Task.checkCancellation()
        result += chunk.toString
      }
      let answer = result.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !answer.isEmpty else { throw LocalModelError.empty }
      return answer
    } onCancel: {
      try? conversation.cancel()
    }
  }
}
