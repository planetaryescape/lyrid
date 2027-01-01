import Foundation
import React

@objc(LyridLibraryStore)
public final class LyridLibraryStore: NSObject, RCTBridgeModule {
  public static let protocolVersion = 1

  private static let commitRequestKeys: Set<String> = [
    "version", "kind", "expectedRevision", "rows",
  ]
  private static let commitRowKeys: Set<String> = [
    "id", "rank", "bodyBase64",
  ]

  private let store: LibrarySQLiteStore?

  public override init() {
    self.store = try? LibrarySQLiteStore()
    super.init()
  }

  public init(store: LibrarySQLiteStore) {
    self.store = store
    super.init()
  }

  public static func moduleName() -> String! { "LyridLibraryStore" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(readLibrary:reject:)
  public func readLibrary(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let store else {
      resolve(Self.errorReply("unavailable"))
      return
    }
    Task {
      do {
        switch try await store.read() {
        case .sqlite(let userVersion, let revision, let rows):
          resolve([
            "version": Self.protocolVersion,
            "kind": "sqlite",
            "userVersion": NSNumber(value: userVersion),
            "revision": NSNumber(value: revision),
            "rows": rows.map { row in
              [
                "id": row.id,
                "rank": NSNumber(value: row.rank),
                "bodyBase64": row.body.base64EncodedString(),
              ] as [String: Any]
            },
          ])
        case .legacyJson(let userVersion, let revision, let payload):
          resolve([
            "version": Self.protocolVersion,
            "kind": "legacyJson",
            "userVersion": NSNumber(value: userVersion),
            "revision": NSNumber(value: revision),
            "payloadBase64": payload.base64EncodedString(),
          ])
        }
      } catch {
        resolve(Self.errorReply(error))
      }
    }
  }

  @objc(commitLibrary:resolve:reject:)
  public func commitLibrary(
    _ request: Any?,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let store else {
      resolve(Self.errorReply("unavailable"))
      return
    }
    let parsed: LibraryCommitRequest
    do {
      parsed = try Self.parseCommitRequest(
        request,
        maxRowBytes: store.maxRowBytes,
        maxSnapshotBytes: store.maxSnapshotBytes,
        maxRowCount: store.maxRowCount
      )
    } catch {
      resolve(Self.errorReply(error))
      return
    }
    Task {
      do {
        let revision = try await store.commit(parsed)
        resolve([
          "version": Self.protocolVersion,
          "kind": "committed",
          "revision": NSNumber(value: revision),
        ])
      } catch {
        resolve(Self.errorReply(error))
      }
    }
  }

  private static func parseCommitRequest(
    _ object: Any?,
    maxRowBytes: Int,
    maxSnapshotBytes: Int,
    maxRowCount: Int
  ) throws(LibrarySQLiteStore.StorageError) -> LibraryCommitRequest {
    guard
      let fields = object as? [String: Any],
      fields.count == commitRequestKeys.count,
      Set(fields.keys) == commitRequestKeys,
      parseSafeInt64(
        fields["version"],
        min: Int64(protocolVersion),
        max: Int64(protocolVersion)
      ) != nil,
      let rawKind = fields["kind"] as? String,
      let kind = LibraryCommitKind(rawValue: rawKind),
      let expectedRevision = parseSafeInt64(
        fields["expectedRevision"],
        min: 0,
        max: LibrarySQLiteStore.maxSafeInteger
      ),
      let rawRows = fields["rows"] as? [Any],
      rawRows.count <= maxRowCount
    else { throw LibrarySQLiteStore.StorageError.corrupt }

    let maxEncodedRowLength = ((maxRowBytes + 2) / 3) * 4
    var rows: [StoredLibraryRow] = []
    rows.reserveCapacity(rawRows.count)
    var totalBytes = 0

    for item in rawRows {
      guard
        let rowFields = item as? [String: Any],
        rowFields.count == commitRowKeys.count,
        Set(rowFields.keys) == commitRowKeys,
        let id = rowFields["id"] as? String,
        let rank = parseSafeInt64(
          rowFields["rank"],
          min: -LibrarySQLiteStore.maxSafeInteger,
          max: LibrarySQLiteStore.maxSafeInteger
        ),
        let bodyBase64 = rowFields["bodyBase64"] as? String,
        !bodyBase64.isEmpty,
        bodyBase64.utf8.count <= maxEncodedRowLength,
        let body = Data(base64Encoded: bodyBase64, options: []),
        !body.isEmpty,
        body.count <= maxRowBytes
      else { throw LibrarySQLiteStore.StorageError.corrupt }

      totalBytes += body.count
      guard totalBytes <= maxSnapshotBytes else {
        throw LibrarySQLiteStore.StorageError.corrupt
      }
      rows.append(StoredLibraryRow(id: id, rank: rank, body: body))
    }

    return LibraryCommitRequest(
      kind: kind,
      expectedRevision: expectedRevision,
      rows: rows
    )
  }

  private static func parseSafeInt64(_ value: Any?, min: Int64, max: Int64) -> Int64? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let doubleValue = number.doubleValue
    guard doubleValue.isFinite,
      doubleValue >= Double(min),
      doubleValue <= Double(max),
      doubleValue.rounded(.towardZero) == doubleValue
    else { return nil }
    if doubleValue == 0, doubleValue.sign == .minus {
      return nil
    }
    return Int64(doubleValue)
  }

  private static func errorReply(_ error: Error) -> [String: Any] {
    switch error as? LibrarySQLiteStore.StorageError {
    case .diskFull:
      return errorReply("disk_full")
    case .corrupt:
      return errorReply("corrupt")
    case .unsupportedRevision:
      return errorReply("unsupported_revision")
    case .staleCommit:
      return errorReply("stale_commit")
    case .unavailable, .none:
      return errorReply("unavailable")
    }
  }

  private static func errorReply(_ code: String) -> [String: Any] {
    ["version": protocolVersion, "kind": "error", "code": code]
  }
}
