import Foundation
import React

@objc(LyridNarrator)
public final class LyridNarrator: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridNarrator" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc public var methodQueue: DispatchQueue { .main }

  @objc(send:resolve:reject:)
  public func send(
    _ request: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      let narrator = SpeechNarrator.shared
      let index = (request["index"] as? NSNumber)?.intValue ?? 0
      switch request["action"] as? String {
      case "load":
        narrator.load(
          id: request["articleId"] as? String ?? "",
          title: request["title"] as? String ?? "",
          source: request["source"] as? String ?? "",
          paragraphs: request["paragraphs"] as? [String] ?? [],
          account: request["account"] as? [String: Any])
      case "play": narrator.play()
      case "clear": narrator.clear()
      case "pause": narrator.pausePlayback()
      case "seek":
        narrator.seek(
          to: index, startPlaying: (request["play"] as? NSNumber)?.boolValue ?? false)
      case "rate": narrator.setRate((request["rate"] as? NSNumber)?.floatValue ?? 1)
      case "voice": narrator.setVoice(request["voice"] as? String ?? "")
      default: return reject("invalid_request", "Unknown narration action", nil)
      }
      resolve(narrator.snapshot)
    }
  }

  @objc(watch:resolve:reject:)
  public func watch(
    _ revision: NSNumber,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      SpeechNarrator.shared.watch(after: revision.intValue) { resolve($0) }
    }
  }

  @objc(voices:reject:)
  public func voices(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    MainActor.assumeIsolated {
      resolve(SpeechNarrator.shared.voices())
    }
  }
}
