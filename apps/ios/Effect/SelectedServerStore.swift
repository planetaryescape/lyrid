import CoreFoundation
import Darwin
import Foundation
import UIKit

public enum SelectedServerStorageError: String, Error, Sendable {
  case invalidOrigin
  case corrupt
  case locked
  case unavailable
}

public protocol SelectedServerFileSystem: Sendable {
  func read(at url: URL, limit: Int) throws -> Data?
  func write(_ data: Data, to url: URL) throws
  func clear(at url: URL) throws
}

public struct SystemSelectedServerFileSystem: SelectedServerFileSystem {
  private let stagingID: @Sendable () -> UUID

  public init(stagingID: @escaping @Sendable () -> UUID = { UUID() }) {
    self.stagingID = stagingID
  }

  public func read(at url: URL, limit: Int) throws -> Data? {
    let descriptor = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard descriptor >= 0 else {
      if errno == ENOENT { return nil }
      if errno == ELOOP { throw SelectedServerStorageError.corrupt }
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    defer { try? handle.close() }
    var metadata = stat()
    guard fstat(descriptor, &metadata) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    guard metadata.st_mode & S_IFMT == S_IFREG, metadata.st_size <= Int64(limit) else {
      throw SelectedServerStorageError.corrupt
    }
    return try handle.read(upToCount: limit + 1) ?? Data()
  }

  public func write(_ data: Data, to url: URL) throws {
    let directory = url.deletingLastPathComponent()
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete]
    )
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete], ofItemAtPath: directory.path
    )
    var excluded = URLResourceValues()
    excluded.isExcludedFromBackup = true
    var directoryURL = directory
    try directoryURL.setResourceValues(excluded)
    var staged = directory.appendingPathComponent(stagingID().uuidString)
    let descriptor = open(staged.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
    guard descriptor >= 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    do {
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.complete], ofItemAtPath: staged.path
      )
      try staged.setResourceValues(excluded)
      try handle.write(contentsOf: data)
      try handle.close()
      guard rename(staged.path, url.path) == 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
      }
    } catch {
      try clear(at: staged)
      throw error
    }
  }

  public func clear(at url: URL) throws {
    guard unlink(url.path) == 0 || errno == ENOENT else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }
}

public actor SelectedServerStore {
  public static let maxRecordBytes = 4_096
  private let fileURL: URL
  private let fileSystem: any SelectedServerFileSystem
  private let protectedDataAvailable: @Sendable () async -> Bool

  public init(
    directory: URL? = nil,
    fileSystem: any SelectedServerFileSystem = SystemSelectedServerFileSystem(),
    protectedDataAvailable: @escaping @Sendable () async -> Bool = {
      await MainActor.run { UIApplication.shared.isProtectedDataAvailable }
    }
  ) throws(SelectedServerStorageError) {
    guard
      let directory = directory
        ?? FileManager.default.urls(
          for: .applicationSupportDirectory, in: .userDomainMask
        ).first?.appendingPathComponent("LyridEffect/SelectedServer", isDirectory: true)
    else {
      throw .unavailable
    }
    self.fileURL = directory.appendingPathComponent("selection.json")
    self.fileSystem = fileSystem
    self.protectedDataAvailable = protectedDataAvailable
  }

  public func read() async throws(SelectedServerStorageError) -> String? {
    guard await protectedDataAvailable() else { throw .locked }
    let data: Data?
    do {
      data = try fileSystem.read(at: fileURL, limit: Self.maxRecordBytes)
    } catch {
      throw await storageError(error)
    }
    guard let data else { return nil }
    guard data.count <= Self.maxRecordBytes,
      let fields = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      Set(fields.keys) == ["version", "serverOrigin"],
      let version = fields["version"] as? NSNumber,
      CFGetTypeID(version) != CFBooleanGetTypeID(), version == NSNumber(value: 1),
      let origin = fields["serverOrigin"] as? String,
      Self.isCanonicalHTTPSOrigin(origin)
    else { throw .corrupt }
    return origin
  }

  public func write(serverOrigin: String) async throws(SelectedServerStorageError) {
    guard Self.isCanonicalHTTPSOrigin(serverOrigin) else { throw .invalidOrigin }
    guard await protectedDataAvailable() else { throw .locked }
    do {
      let data = try JSONSerialization.data(withJSONObject: [
        "version": 1, "serverOrigin": serverOrigin,
      ])
      try fileSystem.write(data, to: fileURL)
    } catch {
      throw await storageError(error)
    }
  }

  public func clear() async throws(SelectedServerStorageError) {
    guard await protectedDataAvailable() else { throw .locked }
    do {
      try fileSystem.clear(at: fileURL)
    } catch {
      throw await storageError(error)
    }
  }

  private func storageError(_ error: Error) async -> SelectedServerStorageError {
    guard await protectedDataAvailable() else { return .locked }
    return error as? SelectedServerStorageError ?? .unavailable
  }

  private static func isCanonicalHTTPSOrigin(_ origin: String) -> Bool {
    guard origin.utf16.count <= 2_048,
      origin.range(of: #"^https://[^\s\\/?#@%]+$"#, options: .regularExpression) != nil,
      let parts = URLComponents(string: origin, encodingInvalidCharacters: false),
      let url = parts.url, let host = url.host()?.lowercased(), !host.isEmpty,
      !host.contains("*"), !host.hasPrefix("."), !host.hasSuffix("."),
      !host.contains(".."),
      !host.hasSuffix(".convex.cloud"), !host.hasSuffix(".convex.site")
    else { return false }
    if let port = parts.port {
      guard (1...65_535).contains(port), port != 443 else { return false }
    }
    if host.contains(":") {
      var bytes = [UInt8](repeating: 0, count: 16)
      guard inet_pton(AF_INET6, host, &bytes) == 1 else { return false }
      let words = stride(from: 0, to: 16, by: 2).map {
        UInt16(bytes[$0]) << 8 | UInt16(bytes[$0 + 1])
      }
      var best = 0..<0
      var start = 0
      for end in 0...8 {
        if end == 8 || words[end] != 0 {
          if end - start > best.count { best = start..<end }
          start = end + 1
        }
      }
      let hex = words.map { String($0, radix: 16) }
      let canonical: String
      if best.count > 1 {
        canonical =
          hex[..<best.lowerBound].joined(separator: ":") + "::"
          + hex[best.upperBound...].joined(separator: ":")
      } else {
        canonical = hex.joined(separator: ":")
      }
      guard host == canonical else { return false }
    } else if let last = host.split(separator: ".").last,
      last.range(of: #"^(?:[0-9]+|0[xX][0-9a-fA-F]*)$"#, options: .regularExpression) != nil
    {
      let octets = host.split(separator: ".", omittingEmptySubsequences: false)
      guard octets.count == 4,
        octets.allSatisfy({ part in
          guard let value = UInt8(part) else { return false }
          return String(value) == part
        })
      else { return false }
    }
    let port = parts.port.map { ":\($0)" } ?? ""
    let formattedHost = host.contains(":") ? "[\(host)]" : host
    return origin == "https://\(formattedHost)\(port)"
  }
}
