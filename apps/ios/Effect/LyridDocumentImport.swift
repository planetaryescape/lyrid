import CryptoKit
import Foundation
import React
import UIKit
import UniformTypeIdentifiers

@objc(LyridDocumentImport)
public final class LyridDocumentImport: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridDocumentImport" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc public var methodQueue: DispatchQueue { .main }

  private var picker: DocumentPickerDelegate?
  private var uploads: [String: URLSessionUploadTask] = [:]
  private static var opened: [[String: Any]] = []

  private static let shelf = FileManager.default.temporaryDirectory
    .appendingPathComponent("LyridImport", isDirectory: true)

  static func accept(_ url: URL) {
    guard url.isFileURL else { return }
    DispatchQueue.global(qos: .userInitiated).async {
      let reply = Self.keep(url)
      DispatchQueue.main.async {
        Self.opened.append(reply)
        LyridEntrypoints.acceptDocument()
      }
    }
  }

  @objc(pick:reject:)
  public func pick(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    if !Self.opened.isEmpty {
      return resolve(Self.opened.removeFirst())
    }
    MainActor.assumeIsolated {
      guard picker == nil, let presenter = Self.presenter() else {
        return resolve(Self.failure("unavailable"))
      }
      let delegate = DocumentPickerDelegate { [weak self] url in
        self?.picker = nil
        guard let url else { return resolve(["kind": "cancelled"]) }
        DispatchQueue.global(qos: .userInitiated).async { resolve(Self.keep(url)) }
      }
      picker = delegate
      let controller = UIDocumentPickerViewController(
        forOpeningContentTypes: [.pdf, .epub], asCopy: true)
      controller.delegate = delegate
      controller.allowsMultipleSelection = false
      presenter.present(controller, animated: true)
    }
  }

  @objc(upload:address:resolve:reject:)
  public func upload(
    _ token: String,
    address: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let file = Self.file(token), let url = URL(string: address), url.scheme == "https",
      uploads[token] == nil
    else { return resolve(Self.failure("upload_failed")) }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue(
      file.pathExtension.lowercased() == "epub" ? "application/epub+zip" : "application/pdf",
      forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 300
    let session = URLSession(configuration: .ephemeral)
    let task = session.uploadTask(with: request, fromFile: file) { [weak self] body, response, _ in
      let code = (response as? HTTPURLResponse)?.statusCode ?? 0
      let reply = body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
      DispatchQueue.main.async {
        self?.uploads[token] = nil
        guard (200..<300).contains(code), let id = reply?["storageId"] as? String else {
          return resolve(Self.failure("upload_failed"))
        }
        resolve(["kind": "stored", "storageId": id])
      }
    }
    uploads[token] = task
    task.resume()
    session.finishTasksAndInvalidate()
  }

  @objc(discard:resolve:reject:)
  public func discard(
    _ token: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    uploads.removeValue(forKey: token)?.cancel()
    if UUID(uuidString: token) != nil {
      try? FileManager.default.removeItem(at: Self.shelf.appendingPathComponent(token))
    }
    resolve(nil)
  }

  private static func failure(_ code: String) -> [String: Any] {
    ["kind": "error", "code": code]
  }

  private static func file(_ token: String) -> URL? {
    guard UUID(uuidString: token) != nil else { return nil }
    return try? FileManager.default.contentsOfDirectory(
      at: shelf.appendingPathComponent(token), includingPropertiesForKeys: nil
    ).first
  }

  private static func keep(_ picked: URL) -> [String: Any] {
    let scoped = picked.startAccessingSecurityScopedResource()
    defer {
      if scoped { picked.stopAccessingSecurityScopedResource() }
      if picked.path.contains("-Inbox/") { try? FileManager.default.removeItem(at: picked) }
    }
    let format = picked.pathExtension.lowercased()
    guard format == "pdf" || format == "epub" else { return failure("unsupported") }
    let token = UUID().uuidString
    let folder = shelf.appendingPathComponent(token, isDirectory: true)
    var kept = false
    defer { if !kept { try? FileManager.default.removeItem(at: folder) } }
    do {
      try? FileManager.default.removeItem(at: shelf)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let copy = folder.appendingPathComponent(picked.lastPathComponent)
      try FileManager.default.copyItem(at: picked, to: copy)
      let size = try copy.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      guard size > 0 else { return failure("empty") }
      guard size <= (format == "epub" ? 32 : 60) * 1024 * 1024 else {
        return failure(format == "epub" ? "too_large_epub" : "too_large_pdf")
      }
      let data = try Data(contentsOf: copy, options: .mappedIfSafe)
      let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      kept = true
      return [
        "kind": "picked", "token": token, "name": picked.lastPathComponent,
        "format": format, "size": size, "sha256": digest,
      ]
    } catch {
      return failure("unreadable")
    }
  }

  @MainActor private static func presenter() -> UIViewController? {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
    var controller = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController
    while let presented = controller?.presentedViewController, !presented.isBeingDismissed {
      controller = presented
    }
    return controller
  }
}

private final class DocumentPickerDelegate: NSObject, UIDocumentPickerDelegate {
  private let finish: (URL?) -> Void

  init(finish: @escaping (URL?) -> Void) {
    self.finish = finish
  }

  func documentPicker(
    _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
  ) {
    finish(urls.first)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(nil)
  }
}
