import Foundation
import SQLite3

struct StoreError: LocalizedError {
  let errorDescription: String?
}

struct StoreFault: Error {
  let detail: String
}

final class StoryStore: @unchecked Sendable {
  private enum Value {
    case text(String)
    case integer(Int)
    case blob(Data)
  }

  private(set) var saved: [Story] = []
  private var database: OpaquePointer?
  private var latest = 0
  private let lock = NSLock()

  init(directory: URL) throws {
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let flags =
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
        | SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
      let file = directory.appending(path: "Library.sqlite")
      guard sqlite3_open_v2(file.path, &database, flags, nil) == SQLITE_OK else { throw failure() }
      try run("PRAGMA secure_delete = ON")
      try migrate(directory.appending(path: "Library.json"))
    } catch {
      close()
      throw error
    }
  }

  deinit { close() }

  func commit(_ additions: [Story], turn: Int? = nil) throws {
    let start = ProcessInfo.processInfo.systemUptime
    let signpost = ReaderDiagnostics.signposter.beginInterval("story_store_commit")
    let onMain = Thread.isMainThread
    defer {
      ReaderDiagnostics.signposter.endInterval("story_store_commit", signpost)
      ReaderDiagnostics.shared.recordStoreCommit(
        durationMs: (ProcessInfo.processInfo.systemUptime - start) * 1000.0, onMainThread: onMain)
    }
    let stories = additions.map { $0.holdingOnlyItsOwnWords() }
    lock.lock()
    defer { lock.unlock() }
    let turn = turn ?? latest + 1
    guard turn > latest else { return }
    try write(stories)
    latest = turn
  }

  private func write(_ stories: [Story]) throws {
    guard stories != saved else { return }
    let previous = Dictionary(
      saved.enumerated().map { ($1.id, (rank: saved.count - $0, story: $1)) },
      uniquingKeysWith: { first, _ in first })
    let kept = Set(stories.map(\.id))
    try transaction {
      for story in saved where !kept.contains(story.id) {
        try run("DELETE FROM stories WHERE id = ?", [.text(story.id.uuidString)])
      }
      for (index, story) in stories.enumerated() {
        let rank = stories.count - index
        let old = previous[story.id]
        if old?.story != story {
          try run(
            """
            INSERT INTO stories (id, rank, body) VALUES (?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET rank = excluded.rank, body = excluded.body
            """,
            [.text(story.id.uuidString), .integer(rank), .blob(try JSONEncoder().encode(story))])
        } else if old?.rank != rank {
          try run(
            "UPDATE stories SET rank = ? WHERE id = ?",
            [.integer(rank), .text(story.id.uuidString)])
        }
      }
    }
    saved = stories
  }

  private func migrate(_ legacy: URL) throws {
    var version = 0
    try run("PRAGMA user_version") { version = Int(sqlite3_column_int64($0, 0)) }
    guard version <= 1 else {
      throw StoreError(
        errorDescription:
          "A newer version of Lyrid saved these downloads. Update Lyrid in the App Store to open them."
      )
    }
    if version == 0 {
      let stories =
        FileManager.default.fileExists(atPath: legacy.path)
        ? try JSONDecoder().decode([Story].self, from: Data(contentsOf: legacy)) : []
      try transaction {
        try run(
          "CREATE TABLE stories (id TEXT PRIMARY KEY NOT NULL, rank INTEGER NOT NULL, body BLOB NOT NULL)"
        )
        for (index, story) in stories.enumerated() {
          try run(
            "INSERT INTO stories (id, rank, body) VALUES (?, ?, ?)",
            [
              .text(story.id.uuidString), .integer(stories.count - index),
              .blob(try JSONEncoder().encode(story)),
            ])
        }
        guard try read() == stories else {
          throw StoreFault(detail: "The existing library could not be copied in full.")
        }
        try run("PRAGMA user_version = 1")
      }
    }
    saved = try read()
    try? write(saved.map { $0.holdingOnlyItsOwnWords() })
  }

  private func read() throws -> [Story] {
    var stories: [Story] = []
    try run("SELECT body FROM stories ORDER BY rank DESC") { row in
      guard let bytes = sqlite3_column_blob(row, 0) else { throw CocoaError(.fileReadCorruptFile) }
      let data = Data(bytes: bytes, count: Int(sqlite3_column_bytes(row, 0)))
      stories.append(try JSONDecoder().decode(Story.self, from: data))
    }
    return stories
  }

  private func transaction(_ work: () throws -> Void) throws {
    try run("BEGIN IMMEDIATE")
    do {
      try work()
      try run("COMMIT")
    } catch {
      try? run("ROLLBACK")
      throw error
    }
  }

  private func run(
    _ sql: String, _ values: [Value] = [], row: (OpaquePointer) throws -> Void = { _ in }
  ) throws {
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(database, sql, -1, &prepared, nil) == SQLITE_OK, let prepared else {
      throw failure()
    }
    defer { sqlite3_finalize(prepared) }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (offset, value) in values.enumerated() {
      let index = Int32(offset + 1)
      let status =
        switch value {
        case .text(let text): sqlite3_bind_text(prepared, index, text, -1, transient)
        case .integer(let number): sqlite3_bind_int64(prepared, index, Int64(number))
        case .blob(let data):
          data.withUnsafeBytes {
            sqlite3_bind_blob(prepared, index, $0.baseAddress, Int32($0.count), transient)
          }
        }
      guard status == SQLITE_OK else { throw failure() }
    }
    while true {
      switch sqlite3_step(prepared) {
      case SQLITE_ROW: try row(prepared)
      case SQLITE_DONE: return
      default: throw failure()
      }
    }
  }

  private func failure() -> StoreFault {
    StoreFault(detail: String(cString: sqlite3_errmsg(database)))
  }

  private func close() {
    sqlite3_close(database)
    database = nil
  }
}
