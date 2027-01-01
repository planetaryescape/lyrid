import Darwin
import Foundation
import LyridEffect
import XCTest

final class LibrarySQLiteStoreCapacityTests: XCTestCase {
  private let guestID = "0A1B2C3D-4E5F-4678-9ABC-DEF012345678"
  private let accountID = "B1234567-89AB-4CDE-8F01-23456789ABCD"
  private var directory: URL!

  override func setUpWithError() throws {
    let temporaryPath = try XCTUnwrap(realpath(FileManager.default.temporaryDirectory.path, nil))
    defer { free(temporaryPath) }
    directory = URL(fileURLWithPath: String(cString: temporaryPath), isDirectory: true)
      .appendingPathComponent("lyrid-capacity-tests-\(UUID().uuidString)", isDirectory: true)
  }

  override func tearDownWithError() throws {
    if let directory {
      try FileManager.default.removeItem(at: directory)
    }
  }

  func testGrowthCountsUntouchedBytesAndRejectsWithoutPoisoningTheStore() async throws {
    let store = LibrarySQLiteStore(directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128)
    _ = try await store.read()
    let guest = StoredLibraryRow(id: guestID, rank: 20, body: Data(repeating: 0x61, count: 64))
    let account = StoredLibraryRow(id: accountID, rank: 10, body: Data(repeating: 0x62, count: 63))
    let migrated = try await store.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [guest, account])
    )
    let boundary = StoredLibraryRow(id: guestID, rank: 30, body: Data(repeating: 0x63, count: 65))
    let revision = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: migrated, rows: [boundary])
    )
    XCTAssertEqual(revision, migrated + 1)

    do {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: revision,
          rows: [StoredLibraryRow(id: guestID, rank: 99, body: Data(repeating: 0x64, count: 66))]
        )
      )
      XCTFail("Expected the final snapshot byte limit to reject growth")
    } catch {
      XCTAssertEqual(error, .corrupt)
    }

    let rejected = try await LibrarySQLiteStore(
      directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128
    ).read()
    XCTAssertEqual(rejected, .sqlite(userVersion: 1, revision: 0, rows: [boundary, account]))

    let smaller = StoredLibraryRow(id: guestID, rank: 31, body: Data(repeating: 0x65, count: 62))
    let retried = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: revision, rows: [smaller])
    )
    XCTAssertEqual(retried, revision + 1)
    let reopened = try await LibrarySQLiteStore(
      directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128
    ).read()
    XCTAssertEqual(reopened, .sqlite(userVersion: 1, revision: 0, rows: [smaller, account]))
  }

  func testCountOverflowRollsBackTheWholeBatchAndAllowsRetryAtTheSameRevision() async throws {
    let store = LibrarySQLiteStore(
      directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128, maxRowCount: 2
    )
    _ = try await store.read()
    let guest = StoredLibraryRow(id: guestID, rank: 20, body: Data(repeating: 0x61, count: 32))
    let account = StoredLibraryRow(id: accountID, rank: 10, body: Data(repeating: 0x62, count: 32))
    let migrated = try await store.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [guest])
    )
    let revision = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: migrated, rows: [account])
    )
    XCTAssertEqual(revision, migrated + 1)

    do {
      _ = try await store.commit(
        LibraryCommitRequest(
          kind: .upsert,
          expectedRevision: revision,
          rows: [
            StoredLibraryRow(id: guestID, rank: 99, body: Data(repeating: 0x63, count: 33)),
            StoredLibraryRow(
              id: "C2345678-9ABC-4DEF-8012-3456789ABCDE",
              rank: 100,
              body: Data(repeating: 0x64, count: 16)
            ),
          ]
        )
      )
      XCTFail("Expected the final row count to reject the batch")
    } catch {
      XCTAssertEqual(error, .corrupt)
    }

    let rejected = try await LibrarySQLiteStore(
      directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128, maxRowCount: 2
    ).read()
    XCTAssertEqual(rejected, .sqlite(userVersion: 1, revision: 0, rows: [guest, account]))
    let smaller = StoredLibraryRow(id: guestID, rank: 30, body: Data(repeating: 0x65, count: 16))
    let retried = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: revision, rows: [smaller])
    )
    XCTAssertEqual(retried, revision + 1)
    let current = try await store.read()
    XCTAssertEqual(current, .sqlite(userVersion: 1, revision: retried, rows: [smaller, account]))
  }

  func testBatchGrowthAndShrinkUseFinalStoredBytesRatherThanIntermediateTotals() async throws {
    let store = LibrarySQLiteStore(directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128)
    _ = try await store.read()
    let guest = StoredLibraryRow(id: guestID, rank: 20, body: Data(repeating: 0x61, count: 60))
    let account = StoredLibraryRow(id: accountID, rank: 10, body: Data(repeating: 0x62, count: 60))
    let migrated = try await store.commit(
      LibraryCommitRequest(kind: .migrate, expectedRevision: 0, rows: [guest, account])
    )
    let grown = StoredLibraryRow(id: guestID, rank: 20, body: Data(repeating: 0x63, count: 70))
    let shrunk = StoredLibraryRow(id: accountID, rank: 10, body: Data(repeating: 0x64, count: 50))
    let revision = try await store.commit(
      LibraryCommitRequest(kind: .upsert, expectedRevision: migrated, rows: [grown, shrunk])
    )
    XCTAssertEqual(revision, migrated + 1)
    let reopened = try await LibrarySQLiteStore(
      directory: directory, maxRowBytes: 80, maxSnapshotBytes: 128
    ).read()
    XCTAssertEqual(reopened, .sqlite(userVersion: 1, revision: 0, rows: [grown, shrunk]))
  }
}
