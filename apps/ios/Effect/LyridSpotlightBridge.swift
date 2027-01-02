import Darwin
import Foundation
import React

@objc(LyridSpotlight)
public final class LyridSpotlight: NSObject, RCTBridgeModule {
  private static let shelf = LyridSpotlightShelf()
  private static let watchQueue = DispatchQueue(
    label: "xyz.planetaryescape.lyrid.effectui.spotlight.watch")
  private static var started = false
  private static var directorySource: DispatchSourceFileSystemObject?
  private static var fileSources: [DispatchSourceFileSystemObject] = []
  private static var pending: Task<Void, Never>?

  public static func moduleName() -> String! { "LyridSpotlight" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  public var methodQueue: DispatchQueue {
    DispatchQueue(label: "xyz.planetaryescape.lyrid.effectui.spotlight")
  }

  @objc(start:reject:)
  public func start(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.startWatching()
    Self.scheduleSync()
    resolve(["version": 1, "kind": "started"])
  }

  @objc(sync:reject:)
  public func sync(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Task {
      do {
        let count = try await Self.syncNow()
        DispatchQueue.main.async {
          resolve(["version": 1, "kind": "indexed", "count": NSNumber(value: count)])
        }
      } catch {
        DispatchQueue.main.async {
          reject("unavailable", "Spotlight index could not update", error)
        }
      }
    }
  }

  private static func syncNow() async throws -> Int {
    let articles = LyridStoryIndex.load()
    try await shelf.update(articles)
    return articles.count
  }

  private static func scheduleSync() {
    watchQueue.async {
      pending?.cancel()
      pending = Task {
        try? await Task.sleep(for: .milliseconds(600))
        guard !Task.isCancelled else { return }
        _ = try? await syncNow()
      }
    }
  }

  private static func startWatching() {
    watchQueue.async {
      guard !started else { return }
      started = true
      armDirectory()
      armFiles()
    }
  }

  private static var directory: URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("LyridEffect", isDirectory: true)
      .appendingPathComponent("Library", isDirectory: true)
  }

  private static func watchFile(
    _ url: URL, events: DispatchSource.FileSystemEvent
  ) -> DispatchSourceFileSystemObject? {
    let descriptor = open(url.path, O_EVTONLY)
    guard descriptor >= 0 else { return nil }
    let source = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: descriptor, eventMask: events, queue: watchQueue)
    source.setEventHandler {
      scheduleSync()
      armFiles()
    }
    source.setCancelHandler { close(descriptor) }
    source.resume()
    return source
  }

  private static func armDirectory() {
    guard let directory else { return }
    try? FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    directorySource?.cancel()
    directorySource = watchFile(directory, events: [.write, .rename, .delete])
  }

  private static func armFiles() {
    guard let directory else { return }
    let candidates = [
      directory.appendingPathComponent("Library.sqlite", isDirectory: false),
      directory.appendingPathComponent("Library.sqlite-wal", isDirectory: false),
      directory.appendingPathComponent("Library.sqlite-journal", isDirectory: false),
      directory.appendingPathComponent("Library.json", isDirectory: false),
    ].filter { FileManager.default.fileExists(atPath: $0.path) }
    for source in fileSources { source.cancel() }
    fileSources = candidates.compactMap { url in
      watchFile(
        url, events: [.write, .extend, .attrib, .delete, .rename, .revoke])
    }
  }
}
