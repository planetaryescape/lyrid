import CryptoKit
import Foundation
import FoundationModels
import Observation

struct GemmaDownload {
  static let url = URL(
    string:
      "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/0cf3bf1bda4b23e529296ca85ea8ba97807e027c/gemma-4-E2B-it.litertlm"
  )!
  static let size: Int64 = 2_588_147_712
  static let digest = "181938105e0eefd105961417e8da75903eacda102c4fce9ce90f50b97139a63c"

  static func requireSpace(_ available: Int64?) throws {
    if let available, available < size { throw CocoaError(.fileWriteOutOfSpace) }
  }

  @concurrent static func checkSpace() async throws {
    let values = try? URL.temporaryDirectory.resourceValues(forKeys: [
      .volumeAvailableCapacityForImportantUsageKey
    ])
    try requireSpace(values?.volumeAvailableCapacityForImportantUsage)
  }

  static func outOfSpace(_ error: Error) -> Bool {
    var current: NSError? = error as NSError
    for _ in 0..<6 {
      guard let item = current else { return false }
      if item.domain == NSCocoaErrorDomain && item.code == NSFileWriteOutOfSpaceError
        || item.domain == NSPOSIXErrorDomain && item.code == ENOSPC
      {
        return true
      }
      current = item.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return false
  }

  static func validate(_ response: URLResponse?, resuming: Bool) throws {
    guard let code = (response as? HTTPURLResponse)?.statusCode else {
      throw LocalModelError.download
    }
    if resuming, [401, 403, 404, 410, 412, 416].contains(code) { throw LocalModelError.expired }
    guard code == 200 || code == 206 else { throw LocalModelError.download }
  }

  static func verify(_ file: URL, size: Int64 = size, digest: String = digest) throws {
    let stream = try FileHandle(forReadingFrom: file)
    defer { try? stream.close() }
    guard try stream.seekToEnd() == size else { throw LocalModelError.verification }
    try stream.seek(toOffset: 0)
    var hash = SHA256()
    while let data = try stream.read(upToCount: 1_048_576), !data.isEmpty {
      try Task.checkCancellation()
      hash.update(data: data)
    }
    let actual = hash.finalize().map { String(format: "%02x", $0) }.joined()
    guard actual == digest else { throw LocalModelError.verification }
  }

  static func prepareDirectory() throws {
    var directory = GemmaModel.directory
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
  }

  static func install(_ temporary: URL) throws {
    try verify(temporary)
    try Task.checkCancellation()
    try prepareDirectory()
    if FileManager.default.fileExists(atPath: GemmaModel.file.path) {
      _ = try FileManager.default.replaceItemAt(GemmaModel.file, withItemAt: temporary)
    } else {
      try FileManager.default.moveItem(at: temporary, to: GemmaModel.file)
    }
  }
}

final class ResumableDownload: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private typealias ResultFile = (URL, URLResponse?)
  private let report: @Sendable (Int) -> Void
  private let lock = NSLock()
  private var continuation: CheckedContinuation<ResultFile, Error>?
  private var finished: Result<ResultFile, Error>?
  private var waitingForResume = false
  private var partial: Data?
  private var destination: Result<URL, Error>?
  private var percent = 0

  init(report: @escaping @Sendable (Int) -> Void) {
    self.report = report
  }

  var resumeData: Data? { lock.withLock { partial } }

  func run(url: URL, resumeData: Data?) async throws -> (URL, URLResponse?) {
    try Task.checkCancellation()
    let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    let task =
      resumeData.map { session.downloadTask(withResumeData: $0) }
      ?? session.downloadTask(with: url)
    task.resume()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { cont in
        lock.withLock { continuation = cont }
        finishIfReady()
      }
    } onCancel: {
      let cancel = self.lock.withLock {
        guard self.finished == nil else { return false }
        self.waitingForResume = true
        return true
      }
      if cancel {
        task.cancel { data in
          self.lock.withLock {
            if let data { self.partial = data }
            self.waitingForResume = false
          }
          self.finishIfReady()
        }
      }
    }
  }

  private func finishIfReady() {
    let ready = lock.withLock {
      () -> (CheckedContinuation<ResultFile, Error>, Result<ResultFile, Error>)? in
      guard !waitingForResume, let finished, let continuation else { return nil }
      self.continuation = nil
      return (continuation, finished)
    }
    if let (cont, outcome) = ready { cont.resume(with: outcome) }
  }

  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    destination = Result {
      let kept = URL.temporaryDirectory.appending(path: "gemma-\(UUID().uuidString).litertlm")
      try FileManager.default.moveItem(at: location, to: kept)
      return kept
    }
  }

  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
  ) {
    let total = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : GemmaDownload.size
    let written = Int(min(100, Double(totalBytesWritten) / Double(total) * 100))
    guard written > percent else { return }
    percent = written
    report(written)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { session.finishTasksAndInvalidate() }
    let outcome = Result {
      if let error {
        if case .success(let file) = destination { try? FileManager.default.removeItem(at: file) }
        throw error
      }
      guard let destination else { throw LocalModelError.download }
      return (try destination.get(), task.response)
    }
    lock.withLock {
      if let data = (error as NSError?)?.userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
        partial = data
      }
      finished = outcome
    }
    finishIfReady()
  }
}

enum OfflineCheck {
  static func run(_ answer: (String, String) async throws -> String) async throws {
    let response = try await answer(
      "Answer with just the requested word.", "Reply with the word ready.")
    try Task.checkCancellation()
    let word = response.trimmingCharacters(
      in: .whitespacesAndNewlines.union(.punctuationCharacters))
    guard word.lowercased() == "ready" else { throw LocalModelError.empty }
  }

  static func apple() async throws {
    try await run { instructions, input in
      try await Insights.appleAnswer(instructions: instructions, input: input).text
    }
  }

  static func gemma() async throws {
    try await run { instructions, input in
      try await GemmaModel.shared.respond(instructions: instructions, input: input, maxTokens: 16)
    }
  }
}

@MainActor @Observable final class OfflineModels {
  static let shared = OfflineModels()
  nonisolated static let resumeFile = GemmaModel.directory.appending(path: "download.resume")
  enum Status: Equatable {
    case absent, installed
    case downloading(Int)
    case verifying, testing, ready, removing
  }
  private(set) var status: Status
  private(set) var problem: String?
  private(set) var canResume: Bool
  @ObservationIgnored private var operation: Task<Void, Never>?
  @ObservationIgnored private var transfer: UUID?
  @ObservationIgnored private var checkAfterDownload = false
  @ObservationIgnored var tryAnswer: () async throws -> Void = OfflineCheck.gemma

  init() {
    status = FileManager.default.fileExists(atPath: GemmaModel.file.path) ? .installed : .absent
    canResume = FileManager.default.fileExists(atPath: Self.resumeFile.path)
  }

  var gemmaAvailable: Bool {
    #if DEBUG
      if Rehearsal.current?.silent == true { return false }
    #endif
    return status == .ready || (status == .installed && problem == nil)
  }

  var available: Bool { gemmaAvailable || Insights.available }

  var appleNeedsSettings: Bool {
    if case .unavailable(.appleIntelligenceNotEnabled) = SystemLanguageModel.default.availability {
      return true
    }
    return false
  }

  private func clearResume() {
    try? FileManager.default.removeItem(at: Self.resumeFile)
    canResume = FileManager.default.fileExists(atPath: Self.resumeFile.path)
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
    operation = Task {
      defer {
        operation = nil
        transfer = nil
      }
      do {
        let existing = startOver ? nil : try? Data(contentsOf: Self.resumeFile)
        if existing == nil {
          try await GemmaDownload.checkSpace()
          try Task.checkCancellation()
          if canResume { clearResume() }
        }
        let (temporary, response) = try await runner.run(
          url: GemmaDownload.url, resumeData: existing)
        defer { try? FileManager.default.removeItem(at: temporary) }
        try GemmaDownload.validate(response, resuming: existing != nil)
        clearResume()
        try Task.checkCancellation()
        status = .verifying
        let installation = Task.detached(priority: .utility) {
          try GemmaDownload.install(temporary)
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
        status = FileManager.default.fileExists(atPath: GemmaModel.file.path) ? .installed : .absent
        if let data = runner.resumeData, !data.isEmpty {
          do {
            try GemmaDownload.prepareDirectory()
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
        } else if GemmaDownload.outOfSpace(error) {
          problem =
            "The download needs 2.59 GB of free space. Free up space on this device and try again."
        } else {
          problem =
            "Couldn’t finish the download. Check your connection and storage, then try again."
        }
      }
    }
  }

  func test() {
    guard operation == nil else { return }
    status = .testing
    operation = Task {
      defer { operation = nil }
      await check()
    }
  }

  private func check() async {
    do {
      try Task.checkCancellation()
      try await tryAnswer()
      try Task.checkCancellation()
      problem = nil
      status = .ready
    } catch {
      status = .installed
      if !Task.isCancelled {
        problem =
          "The offline check failed. Try the check again or remove the download."
      }
    }
  }

  func cancel() { operation?.cancel() }

  func releaseMemory(underPressure: Bool) async {
    checkAfterDownload = false
    if status == .testing { cancel() }
    if underPressure, status != .absent, status != .removing {
      if status == .ready { status = .installed }
      problem = "Low memory. Check offline answers again."
    }
    await GemmaModel.shared.unload()
  }

  func remove() {
    guard operation == nil else { return }
    status = .removing
    problem = nil
    clearResume()
    operation = Task {
      defer { operation = nil }
      await GemmaModel.shared.unload()
      do {
        for url in [GemmaModel.cache, GemmaModel.directory]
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
  }

  var appleState: String {
    switch SystemLanguageModel.default.availability {
    case .available: return "Available"
    case .unavailable(.deviceNotEligible): return "Unsupported device"
    case .unavailable(.appleIntelligenceNotEnabled): return "Turn on in iOS Settings"
    case .unavailable(.modelNotReady): return "Preparing"
    default: return "Unavailable"
    }
  }
}
