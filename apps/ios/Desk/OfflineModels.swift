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

  static func install(_ temporary: URL) throws {
    try verify(temporary)
    try Task.checkCancellation()
    var directory = GemmaModel.directory
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    if FileManager.default.fileExists(atPath: GemmaModel.file.path) {
      _ = try FileManager.default.replaceItemAt(GemmaModel.file, withItemAt: temporary)
    } else {
      try FileManager.default.moveItem(at: temporary, to: GemmaModel.file)
    }
  }
}

private final class DownloadProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  let report: @Sendable (Double) -> Void
  init(report: @escaping @Sendable (Double) -> Void) { self.report = report }
  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {}
  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
  ) {
    report(min(1, Double(totalBytesWritten) / Double(GemmaDownload.size)))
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
  enum Status: Equatable {
    case absent, installed
    case downloading(Int)
    case verifying, testing, ready, removing
  }
  private(set) var status: Status
  private(set) var problem: String?
  @ObservationIgnored private var operation: Task<Void, Never>?

  init() {
    status = FileManager.default.fileExists(atPath: GemmaModel.file.path) ? .installed : .absent
  }

  var gemmaAvailable: Bool {
    #if DEBUG
      if Rehearsal.current?.silent == true { return false }
    #endif
    return status == .ready || (status == .installed && problem == nil)
  }

  var available: Bool { gemmaAvailable || Insights.available }

  func download() {
    guard operation == nil else { return }
    status = .downloading(0)
    problem = nil
    operation = Task {
      defer { operation = nil }
      do {
        let progress = DownloadProgress { [self] fraction in
          let percent = Int(fraction * 100)
          Task { @MainActor in
            if case .downloading(let last) = self.status, percent > last {
              self.status = .downloading(percent)
            }
          }
        }
        let (temporary, response) = try await URLSession.shared.download(
          from: GemmaDownload.url, delegate: progress)
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
          throw LocalModelError.download
        }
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
        await check()
      } catch {
        status = FileManager.default.fileExists(atPath: GemmaModel.file.path) ? .installed : .absent
        if Task.isCancelled { return }
        if case LocalModelError.verification = error {
          problem = "The download didn’t match Google’s file. Download it again."
        } else if (error as NSError).code == NSFileWriteOutOfSpaceError {
          problem = "Free up space on this device and try again."
        } else {
          problem =
            "Couldn’t finish the download. Check your connection and storage, then try again."
        }
      }
    }
  }

  func test() {
    guard operation == nil else { return }
    operation = Task {
      defer { operation = nil }
      await check()
    }
  }

  private func check() async {
    status = .testing
    problem = nil
    do {
      try await OfflineCheck.gemma()
      status = .ready
    } catch {
      status = .installed
      if !Task.isCancelled {
        problem =
          "Gemma couldn’t answer on this device. Try the check again or remove the download."
      }
    }
  }

  func cancel() { operation?.cancel() }

  func remove() {
    guard operation == nil else { return }
    status = .removing
    problem = nil
    operation = Task {
      defer { operation = nil }
      await GemmaModel.shared.unload()
      do {
        for url in [GemmaModel.cache, GemmaModel.directory]
        where FileManager.default.fileExists(atPath: url.path) {
          try FileManager.default.removeItem(at: url)
        }
        status = .absent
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
    case .unavailable(.appleIntelligenceNotEnabled): return "Turn on in Settings"
    case .unavailable(.modelNotReady): return "Preparing"
    default: return "Unavailable"
    }
  }
}
