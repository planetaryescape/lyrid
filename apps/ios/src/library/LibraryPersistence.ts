import { Context, type Effect, Schema } from "effect";
import type { EncodedStoredStoryRow } from "../story/StoryCodec";
import { NonNegativeInt } from "../story/SwiftPrimitives";

/**
 * Monotonic ordering token owned by the single local persistence executor,
 * incremented on every committed library transaction.
 */
export const StoreRevision = NonNegativeInt.pipe(Schema.brand("StoreRevision"));
export type StoreRevision = typeof StoreRevision.Type;

/** Closed set of privacy-safe persistence failure reasons surfaced to callers. */
export const LibraryPersistenceFailureReason = Schema.Literals([
  "unavailable",
  "disk_full",
  "corrupt",
  "unsupported_revision",
  "stale_commit",
]);
export type LibraryPersistenceFailureReason =
  typeof LibraryPersistenceFailureReason.Type;

/** Typed local library persistence failure carrying no file paths or reading content. */
export class LibraryPersistenceError extends Schema.TaggedError<
  LibraryPersistenceError,
  { readonly brand: unique symbol }
>()("Library.PersistenceError", {
  reason: LibraryPersistenceFailureReason,
}) {}

/** Raw persisted row read from `Library.sqlite` before StoryCodec decoding. */
export interface PersistedStoryRow {
  readonly id: string;
  readonly rank: number;
  readonly body: Uint8Array;
}

/**
 * Raw persistence snapshot returned by `LibraryPersistence.read`.
 * Matches `StoryCodec.LibrarySnapshotInput` while carrying the store's
 * monotonic `revision` token for optimistic commit fencing.
 */
export type LibraryStoreSnapshot =
  | {
      readonly _tag: "sqlite";
      readonly userVersion: number;
      readonly revision: StoreRevision;
      readonly rows: ReadonlyArray<PersistedStoryRow>;
    }
  | {
      readonly _tag: "legacyJson";
      readonly userVersion: number;
      readonly revision: StoreRevision;
      readonly payload: Uint8Array;
    };

/**
 * Atomic persistence write request for `LibraryPersistence.commit`.
 *
 * - `migrate`: populates `stories` from decoded revision-0 `Library.json` rows
 *   using canonical uppercase keys and sets `PRAGMA user_version = 1` in one
 *   transaction, leaving `Library.json` untouched on disk.
 * - `upsert`: inserts or updates only the listed rows in a revision-1 SQLite
 *   database without rewriting untouched guest, hidden-account, or twin rows.
 *   Updates preserve the exact persisted SQLite `id` key spelling, and native
 *   persistence rejects case-changing collisions for the same logical UUID
 *   with `corrupt`.
 */
export type LibraryCommitRequest =
  | {
      readonly _tag: "migrate";
      readonly expectedRevision: StoreRevision;
      readonly rows: ReadonlyArray<EncodedStoredStoryRow>;
    }
  | {
      readonly _tag: "upsert";
      readonly expectedRevision: StoreRevision;
      readonly rows: ReadonlyArray<EncodedStoredStoryRow>;
    };

/** Outcome returned only after the local SQLite transaction commits durably. */
export interface LibraryCommitResult {
  readonly revision: StoreRevision;
}

/** Minimal typed persistence boundary consumed by `ReadingLibrary`. */
export interface LibraryPersistenceInterface {
  /**
   * Reads the current SQLite rows or unmigrated legacy JSON snapshot without
   * creating files or mutating storage, rejecting case-variant duplicate IDs
   * as `corrupt`.
   */
  readonly read: Effect.Effect<LibraryStoreSnapshot, LibraryPersistenceError>;
  /**
   * Executes a revision-fenced atomic transaction and returns a strictly
   * greater `StoreRevision` after commit.
   */
  readonly commit: (
    request: LibraryCommitRequest,
  ) => Effect.Effect<LibraryCommitResult, LibraryPersistenceError>;
}

/** Effect service tag for local protected library persistence. */
export class LibraryPersistence extends Context.Service<
  LibraryPersistence,
  LibraryPersistenceInterface
>()("@lyrid/ios/LibraryPersistence") {}
