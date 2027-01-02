import Foundation
import React

@objc(LyridLocalModels)
public final class LyridLocalModels: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridLocalModels" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc public var methodQueue: DispatchQueue { .main }

  @objc(localModelStatus:reject:)
  public func localModelStatus(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      resolve(LocalModelCenter.shared.snapshot())
    }
  }

  @objc(startDownload:resolve:reject:)
  public func startDownload(
    _ startOver: Bool,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      let center = LocalModelCenter.shared
      center.download(startOver: startOver)
      resolve(center.snapshot())
    }
  }

  @objc(cancelDownload:reject:)
  public func cancelDownload(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      let center = LocalModelCenter.shared
      center.cancel()
      resolve(center.snapshot())
    }
  }

  @objc(testDownloaded:reject:)
  public func testDownloaded(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Task { @MainActor in
      await LocalModelCenter.shared.test()
      resolve(LocalModelCenter.shared.snapshot())
    }
  }

  @objc(testBuiltIn:reject:)
  public func testBuiltIn(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Task { @MainActor in
      do {
        try await LocalModelCheck.apple()
        resolve(["version": 1, "kind": "builtIn", "ok": true])
      } catch {
        resolve(["version": 1, "kind": "builtIn", "ok": false])
      }
    }
  }

  @objc(removeDownloaded:reject:)
  public func removeDownloaded(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Task { @MainActor in
      await LocalModelCenter.shared.remove()
      resolve(LocalModelCenter.shared.snapshot())
    }
  }

  @objc(answer:resolve:reject:)
  public func answer(
    _ request: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let instructions = request["instructions"] as? String ?? ""
    let input = request["input"] as? String ?? ""
    let maxTokens = (request["maxTokens"] as? NSNumber)?.intValue ?? 320
    let schema = request["schema"] as? String
    let speculative = (request["speculative"] as? NSNumber)?.boolValue ?? false
    Task { @MainActor in
      do {
        let reply = try await LocalModelCenter.shared.answer(
          instructions: instructions, input: input, maxTokens: maxTokens, schema: schema,
          speculative: speculative)
        resolve([
          "version": 1, "kind": "answer", "text": reply.text, "source": reply.source,
        ])
      } catch {
        resolve(Self.failure(error))
      }
    }
  }

  private static func failure(_ error: Error) -> [String: Any] {
    let code: String
    if error is CancellationError {
      code = "cancelled"
    } else if error is LocalAnswerSafety {
      code = "stopped"
    } else if let model = error as? LocalModelError {
      switch model {
      case .empty: code = "empty"
      case .unavailable: code = "unavailable"
      default: code = "failed"
      }
    } else {
      code = "failed"
    }
    return ["version": 1, "kind": "error", "code": code]
  }
}
