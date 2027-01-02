import Foundation
import UIKit

@MainActor
final class LocalModelCenter {
  static let shared = LocalModelCenter()
  nonisolated static let resumeFile = LocalGemmaModel.directory.appending(path: "download.resume")
  enum Status: Equatable {
    case absent, installed
    case downloading(Int)
    case verifying, testing, ready, removing
  }

  private(set) var status: Status
  private(set) var problem: String?
  private(set) var canResume: Bool
  private var operation: Task<Void, Never>?
  private var transfer: UUID?
  private var checkAfterDownload = false

  private init() {
    status = FileManager.default.fileExists(atPath: LocalGemmaModel.file.path) ? .installed : .absent
    canResume = FileManager.default.fileExists(atPath: Self.resumeFile.path)
    NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
    ) { [weak self] _ in
      Task { @MainActor in await self?.releaseMemory(underPressure: true) }
    }
  }

  var gemmaAvailable: Bool {
    status == .ready || (status == .installed && problem == nil)
  }

  var available: Bool { gemmaAvailable || LocalAppleModel.available }

  private func clearResume() {
    try? FileManager.default.removeItem(at: Self.resumeFile)
    canResume = FileManager.default.fileExists(atPath: Self.resumeFile.path)
  }

  func snapshot() -> [String: Any] {
    let state: String
    let percent: Int
    switch status {
    case .absent:
      state = "absent"
      percent = 0
    case .installed:
      state = "installed"
      percent = 0
    case .downloading(let value):
      state = "downloading"
      percent = value
    case .verifying:
      state = "verifying"
      percent = 0
    case .testing:
      state = "testing"
      percent = 0
    case .ready:
      state = "ready"
      percent = 100
    case .removing:
      state = "removing"
      percent = 0
    }
    return [
      "version": 1,
      "kind": "status",
      "state": state,
      "percent": percent,
      "canResume": canResume,
      "problem": problem.map { $0 as Any } ?? NSNull(),
      "gemmaAvailable": gemmaAvailable,
      "appleAvailable": LocalAppleModel.available,
      "appleState": LocalAppleModel.state,
      "appleNeedsSettings": LocalAppleModel.needsSettings,
      "available": available,
    ]
  }

  func download(startOver: Bool = false) {
    guard operation == nil, status == .absent else { return }
    let id = UUID()
    transfer = id
    checkAfterDownload = true
    status = .downloading(0)
    problem = nil
    let runner = ResumableDownload { [weak self] percent in
      Task { @MainActor in
        guard let self, self.transfer == id, case .downloading(let last) = self.status,
          percent > last
        else { return }
        self.status = .downloading(percent)
      }
    }
    operation = Task { @MainActor in
      defer {
        operation = nil
        transfer = nil
      }
      do {
        let existing = startOver ? nil : try? Data(contentsOf: Self.resumeFile)
        if existing == nil {
          try await LocalGemmaDownload.checkSpace()
          try Task.checkCancellation()
          if canResume { clearResume() }
        }
        let (temporary, response) = try await runner.run(
          url: LocalGemmaDownload.url, resumeData: existing)
        defer { try? FileManager.default.removeItem(at: temporary) }
        try LocalGemmaDownload.validate(response, resuming: existing != nil)
        clearResume()
        try Task.checkCancellation()
        status = .verifying
        let installation = Task.detached(priority: .utility) {
          try LocalGemmaDownload.install(temporary)
        }
        try await withTaskCancellationHandler {
          try await installation.value
        } onCancel: {
          installation.cancel()
        }
        try Task.checkCancellation()
        if checkAfterDownload {
          status = .testing
          await check()
        } else {
          status = .installed
        }
      } catch {
        status = FileManager.default.fileExists(atPath: LocalGemmaModel.file.path) ? .installed : .absent
        if let data = runner.resumeData, !data.isEmpty {
          do {
            try LocalGemmaDownload.prepareDirectory()
            try data.write(to: Self.resumeFile, options: .atomic)
          } catch {
            clearResume()
            problem =
              "Couldn’t save the partial download. Check your storage and download it again."
            return
          }
        }
        canResume = FileManager.default.fileExists(atPath: Self.resumeFile.path)
        if case LocalModelError.expired = error {
          clearResume()
          problem = "The link for the partial download expired. Start the download again."
        } else if Task.isCancelled {
          if !canResume {
            problem = "This download couldn’t be paused. Start it again when you’re ready."
          }
        } else if case LocalModelError.verification = error {
          clearResume()
          problem =
            "The download from Hugging Face didn’t match the expected file. Download it again."
        } else if LocalGemmaDownload.outOfSpace(error) {
          problem =
            "The download needs 2.59 GB of free space. Free up space on this device and try again."
        } else {
          problem =
            "Couldn’t finish the download. Check your connection and storage, then try again."
        }
      }
    }
  }

  func cancel() {
    operation?.cancel()
  }

  func test() async {
    guard operation == nil else { return }
    status = .testing
    let task = Task { @MainActor in
      defer { operation = nil }
      await check()
    }
    operation = task
    await task.value
  }

  func remove() async {
    guard operation == nil else { return }
    status = .removing
    problem = nil
    clearResume()
    let task = Task { @MainActor in
      defer { operation = nil }
      await LocalGemmaModel.shared.unload()
      do {
        for url in [LocalGemmaModel.cache, LocalGemmaModel.directory]
        where FileManager.default.fileExists(atPath: url.path) {
          try FileManager.default.removeItem(at: url)
        }
        status = .absent
        canResume = false
      } catch {
        status = .installed
        problem = "Couldn’t remove the download. Try again."
      }
    }
    operation = task
    await task.value
  }

  private func check() async {
    do {
      try Task.checkCancellation()
      try await LocalModelCheck.gemma()
      try Task.checkCancellation()
      problem = nil
      status = .ready
    } catch {
      status = FileManager.default.fileExists(atPath: LocalGemmaModel.file.path) ? .installed : .absent
      if !Task.isCancelled {
        problem =
          "The offline check failed. Try the check again or remove the download."
      }
    }
  }

  func releaseMemory(underPressure: Bool) async {
    checkAfterDownload = false
    if status == .testing { cancel() }
    if underPressure, status != .absent, status != .removing {
      if status == .ready { status = .installed }
      problem = "Low memory. Check offline answers again."
    }
    await LocalGemmaModel.shared.unload()
  }

  func answer(
    instructions: String, input: String, maxTokens: Int = 320, schema: String? = nil,
    speculative: Bool = false
  ) async throws -> (text: String, source: String) {
    if gemmaAvailable {
      do {
        let text = try await LocalGemmaModel.shared.respond(
          instructions: instructions, input: input, maxTokens: maxTokens, schema: schema,
          speculative: speculative)
        return (text, "Gemma 4 · On this device")
      } catch is CancellationError {
        throw CancellationError()
      } catch {
        try Task.checkCancellation()
        try LocalAnswerSafety.stopIfBlocked(error)
      }
    }
    let text = try await LocalAppleModel.answer(instructions: instructions, input: input)
    return (text, "Apple Intelligence · On this device")
  }
}
