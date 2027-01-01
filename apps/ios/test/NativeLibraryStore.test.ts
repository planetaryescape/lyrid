import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Schema,
} from "effect";
import { Base64 } from "effect/encoding";
import { StoryGeneration } from "../src/library/LibraryModels";
import {
  type LibraryCommitRequest,
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  MAX_LIBRARY_ROW_BYTES,
  MAX_LIBRARY_ROW_COUNT,
  MAX_LIBRARY_SNAPSHOT_BYTES,
  NATIVE_LIBRARY_STORE_MODULE_NAME,
  NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
  NativeLibraryStoreLive,
} from "../src/library/NativeLibraryStore";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import { decodeStory, encodeStoredStoryRow } from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(SWIFT_FIXTURE_PATH));
const FIXTURE_WIRE = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(new TextDecoder().decode(FIXTURE_BYTES)));

const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const LOWERCASE_GUEST_ID = StoryId.make("9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");

const ALL_ERROR_REASONS: ReadonlyArray<LibraryPersistenceFailureReason> = [
  "unavailable",
  "disk_full",
  "corrupt",
  "unsupported_revision",
  "stale_commit",
];

const storeLayer = (module: unknown, os = "ios") =>
  NativeLibraryStoreLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_LIBRARY_STORE_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

interface WireRowRecord {
  readonly id: string;
  readonly rank: number;
  readonly bodyBase64: string;
}

interface WireCommitRecord {
  readonly version: number;
  readonly kind: "migrate" | "upsert";
  readonly expectedRevision: number;
  readonly rows: ReadonlyArray<WireRowRecord>;
}

function makeFakeNativeLibraryModule(
  initial:
    | {
        readonly kind: "sqlite";
        readonly userVersion: number;
        readonly revision: number;
        readonly rows: ReadonlyArray<WireRowRecord>;
      }
    | {
        readonly kind: "legacyJson";
        readonly userVersion: number;
        readonly revision: number;
        readonly payloadBase64: string;
      },
) {
  let kind: "sqlite" | "legacyJson" = initial.kind;
  let userVersion = initial.userVersion;
  let revision = initial.revision;
  const legacyPayloadBase64 =
    initial.kind === "legacyJson" ? initial.payloadBase64 : "";
  const stored = new Map<string, WireRowRecord>();
  if (initial.kind === "sqlite") {
    for (const row of initial.rows) {
      stored.set(row.id, row);
    }
  }
  const commits: Array<WireCommitRecord> = [];

  return {
    commits,
    stored,
    module: {
      readLibrary: async () => {
        if (kind === "legacyJson") {
          return {
            version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
            kind: "legacyJson",
            userVersion,
            revision,
            payloadBase64: legacyPayloadBase64,
          };
        }
        return {
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "sqlite",
          userVersion,
          revision,
          rows: Array.from(stored.values()),
        };
      },
      commitLibrary: async (request: WireCommitRecord) => {
        commits.push(request);
        if (request.expectedRevision !== revision) {
          return {
            version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
            kind: "error",
            code: "stale_commit",
          };
        }
        if (request.kind === "migrate") {
          kind = "sqlite";
          userVersion = 1;
          stored.clear();
          for (const row of request.rows) {
            stored.set(row.id, row);
          }
        } else {
          for (const row of request.rows) {
            stored.set(row.id, row);
          }
        }
        revision += 1;
        return {
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "committed",
          revision,
        };
      },
    },
  };
}

describe("NativeLibraryStore", () => {
  it.effect(
    "transfers exact wire envelopes, arbitrary bytes, original ID spelling, ranks, and emits no logs",
    () => {
      const binaryA = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
      const backing = new Uint8Array([9, 9, 0xde, 0xad, 0xbe, 0xef, 0x00, 8]);
      const subarrayB = backing.subarray(2, 7);
      const mixedId = StoryId.make("9B1deb4d-3b7D-4bad-9bdd-2B0d7b3dcb6d");
      const fake = makeFakeNativeLibraryModule({
        kind: "sqlite",
        userVersion: 1,
        revision: 3,
        rows: [
          {
            id: LOWERCASE_GUEST_ID,
            rank: -42,
            bodyBase64: Base64.encode(binaryA),
          },
          {
            id: mixedId,
            rank: Number.MAX_SAFE_INTEGER,
            bodyBase64: Base64.encode(subarrayB),
          },
        ],
      });
      const logged: Array<unknown> = [];
      const captureLogger = Logger.layer([
        Logger.make((options) => {
          logged.push(options.message);
        }),
      ]);

      return Effect.gen(function* () {
        const persistence = yield* LibraryPersistence;
        const snapshot = yield* persistence.read;
        expect(snapshot).toEqual({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(3),
          rows: [
            { id: LOWERCASE_GUEST_ID, rank: -42, body: binaryA },
            { id: mixedId, rank: Number.MAX_SAFE_INTEGER, body: subarrayB },
          ],
        });

        const upsertResult = yield* persistence.commit({
          _tag: "upsert",
          expectedRevision: StoreRevision.make(3),
          rows: [
            { id: LOWERCASE_GUEST_ID, rank: -42, body: subarrayB },
            { id: mixedId, rank: 0, body: binaryA },
          ],
        });
        expect(upsertResult).toEqual({ revision: StoreRevision.make(4) });
        expect(fake.commits).toEqual([
          {
            version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
            kind: "upsert",
            expectedRevision: 3,
            rows: [
              {
                id: LOWERCASE_GUEST_ID,
                rank: -42,
                bodyBase64: Base64.encode(subarrayB),
              },
              {
                id: mixedId,
                rank: 0,
                bodyBase64: Base64.encode(binaryA),
              },
            ],
          },
        ]);

        const migrateResult = yield* persistence.commit({
          _tag: "migrate",
          expectedRevision: StoreRevision.make(4),
          rows: [],
        });
        expect(migrateResult).toEqual({ revision: StoreRevision.make(5) });
        expect(fake.commits[1]).toEqual({
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "migrate",
          expectedRevision: 4,
          rows: [],
        });

        const emptyAfterMigrate = yield* persistence.read;
        expect(emptyAfterMigrate).toEqual({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(5),
          rows: [],
        });
        expect(logged).toEqual([]);
      }).pipe(
        Effect.provide(Layer.merge(storeLayer(fake.module), captureLogger)),
      );
    },
  );

  it.effect(
    "decodes legacyJson snapshots byte-for-byte including empty payloads and preserves non-semantic values",
    () => {
      const rawBytes = new Uint8Array([0xff, 0x00, 0x80, 0xfe]);
      return Effect.gen(function* () {
        for (const [payloadBase64, expectedBytes] of [
          [Base64.encode(rawBytes), rawBytes],
          ["", new Uint8Array(0)],
        ] as const) {
          const snapshot = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return yield* persistence.read;
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: async () => ({
                  version: 1,
                  kind: "legacyJson",
                  userVersion: 0,
                  revision: 0,
                  payloadBase64,
                }),
                commitLibrary: async () => ({
                  version: 1,
                  kind: "committed",
                  revision: 1,
                }),
              }),
            ),
          );
          expect(snapshot).toEqual({
            _tag: "legacyJson",
            userVersion: 0,
            revision: StoreRevision.make(0),
            payload: expectedBytes,
          });
        }

        // Adapter must not repeat StoryCodec semantic checks (userVersion support,
        // non-UUID IDs, duplicate IDs, non-JSON bytes, or row ordering).
        const passThrough = yield* Effect.gen(function* () {
          const persistence = yield* LibraryPersistence;
          return yield* persistence.read;
        }).pipe(
          Effect.provide(
            storeLayer({
              readLibrary: async () => ({
                version: 1,
                kind: "sqlite",
                userVersion: 2,
                revision: 7,
                rows: [
                  {
                    id: "not-a-uuid",
                    rank: 1,
                    bodyBase64: Base64.encode(rawBytes),
                  },
                  {
                    id: "NOT-A-UUID",
                    rank: 99,
                    bodyBase64: Base64.encode(rawBytes),
                  },
                ],
              }),
              commitLibrary: async () => ({
                version: 1,
                kind: "committed",
                revision: 8,
              }),
            }),
          ),
        );
        expect(passThrough).toEqual({
          _tag: "sqlite",
          userVersion: 2,
          revision: StoreRevision.make(7),
          rows: [
            { id: "not-a-uuid", rank: 1, body: rawBytes },
            { id: "NOT-A-UUID", rank: 99, body: rawBytes },
          ],
        });
      });
    },
  );

  for (const reason of ALL_ERROR_REASONS) {
    it.effect(
      `preserves native error distinction ${reason} on read and commit`,
      () =>
        Effect.gen(function* () {
          const persistence = yield* LibraryPersistence;
          const readError = yield* Effect.flip(persistence.read);
          const commitError = yield* Effect.flip(
            persistence.commit({
              _tag: "upsert",
              expectedRevision: StoreRevision.make(0),
              rows: [],
            }),
          );
          const expected = new LibraryPersistenceError({ reason });
          expect(readError).toEqual(expected);
          expect(commitError).toEqual(expected);
        }).pipe(
          Effect.provide(
            storeLayer({
              readLibrary: async () => ({
                version: 1,
                kind: "error",
                code: reason,
              }),
              commitLibrary: async () => ({
                version: 1,
                kind: "error",
                code: reason,
              }),
            }),
          ),
        ),
    );
  }

  it.effect(
    "rejects malformed read and commit wire replies as corrupt without leaking payload fields",
    () =>
      Effect.gen(function* () {
        const validRow = {
          id: FERRY_GUEST_ID,
          rank: 1,
          bodyBase64: Base64.encode(new Uint8Array([1])),
        };
        const sparseRows: Array<unknown> = [];
        sparseRows.length = 1;

        const corruptReadReplies: ReadonlyArray<unknown> = [
          null,
          {},
          { version: 2, kind: "sqlite", userVersion: 1, revision: 0, rows: [] },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [],
            extra: "secret-reading-title",
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1.5,
            revision: 0,
            rows: [],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: -0,
            revision: 0,
            rows: [],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: -1,
            rows: [],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: -0,
            rows: [],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: Number.MAX_SAFE_INTEGER + 1,
            rows: [],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: "not-an-array",
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: sparseRows,
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, extra: "secret-row-field" }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, rank: -0 }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, rank: 1.5 }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, bodyBase64: "" }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, bodyBase64: "SGVs\nbG8=" }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, bodyBase64: "SGVs\rbG8=" }],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [{ ...validRow, bodyBase64: "not*base64" }],
          },
          {
            version: 1,
            kind: "legacyJson",
            userVersion: 0,
            revision: 0,
            payloadBase64: "SGVsbG8",
          },
          {
            version: 1,
            kind: "legacyJson",
            userVersion: 0,
            revision: 0,
            payloadBase64: "SGVs\nbG8=",
          },
          { version: 1, kind: "error", code: "unknown_code" },
          {
            version: 1,
            kind: "error",
            code: "corrupt",
            detail: "/var/mobile/secret",
          },
        ];

        for (const reply of corruptReadReplies) {
          const err = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return yield* Effect.flip(persistence.read);
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: async () => reply,
                commitLibrary: async () => ({
                  version: 1,
                  kind: "committed",
                  revision: 1,
                }),
              }),
            ),
          );
          expect(err).toEqual(
            new LibraryPersistenceError({ reason: "corrupt" }),
          );
          expect(JSON.stringify(err)).not.toContain("secret");
          expect(JSON.stringify(err)).not.toContain("/var/mobile");
        }

        const commitRequest: LibraryCommitRequest = {
          _tag: "upsert",
          expectedRevision: StoreRevision.make(5),
          rows: [],
        };
        const corruptCommitReplies: ReadonlyArray<unknown> = [
          null,
          { version: 2, kind: "committed", revision: 6 },
          { version: 1, kind: "ok", revision: 6 },
          {
            version: 1,
            kind: "committed",
            revision: 6,
            extra: "secret-commit-field",
          },
          { version: 1, kind: "committed", revision: 5 },
          { version: 1, kind: "committed", revision: 4 },
          { version: 1, kind: "committed", revision: -1 },
          { version: 1, kind: "committed", revision: 6.5 },
          { version: 1, kind: "error", code: "not_in_enum" },
        ];

        for (const reply of corruptCommitReplies) {
          const err = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return yield* Effect.flip(persistence.commit(commitRequest));
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: async () => ({
                  version: 1,
                  kind: "sqlite",
                  userVersion: 1,
                  revision: 5,
                  rows: [],
                }),
                commitLibrary: async () => reply,
              }),
            ),
          );
          expect(err).toEqual(
            new LibraryPersistenceError({ reason: "corrupt" }),
          );
          expect(JSON.stringify(err)).not.toContain("secret");
        }
      }),
  );

  it.effect(
    "fails closed as unavailable on absent/incomplete module, non-iOS OS, rejections, and sync throws without leaking details",
    () =>
      Effect.gen(function* () {
        const expected = new LibraryPersistenceError({ reason: "unavailable" });
        const request: LibraryCommitRequest = {
          _tag: "upsert",
          expectedRevision: StoreRevision.make(0),
          rows: [],
        };

        for (const scenario of [
          { os: "ios", module: undefined },
          { os: "ios", module: { readLibrary: async () => ({}) } },
          { os: "ios", module: { commitLibrary: async () => ({}) } },
          {
            os: "android",
            module: {
              readLibrary: async () => ({
                version: 1,
                kind: "sqlite",
                userVersion: 1,
                revision: 0,
                rows: [],
              }),
              commitLibrary: async () => ({
                version: 1,
                kind: "committed",
                revision: 1,
              }),
            },
          },
        ]) {
          const [readErr, commitErr] = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return [
              yield* Effect.flip(persistence.read),
              yield* Effect.flip(persistence.commit(request)),
            ] as const;
          }).pipe(Effect.provide(storeLayer(scenario.module, scenario.os)));
          expect(readErr).toEqual(expected);
          expect(commitErr).toEqual(expected);
        }

        for (const mode of ["reject", "throw"] as const) {
          const trigger = () => {
            if (mode === "throw") {
              throw new Error("/var/mobile/Containers/private-note-text");
            }
            return Promise.reject(
              new Error("/var/mobile/Containers/private-note-text"),
            );
          };
          const [readErr, commitErr] = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return [
              yield* Effect.flip(persistence.read),
              yield* Effect.flip(persistence.commit(request)),
            ] as const;
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: trigger,
                commitLibrary: trigger,
              }),
            ),
          );
          expect(readErr).toEqual(expected);
          expect(commitErr).toEqual(expected);
          expect(JSON.stringify([readErr, commitErr])).not.toContain(
            "/var/mobile",
          );
          expect(JSON.stringify([readErr, commitErr])).not.toContain(
            "private-note-text",
          );
        }
      }),
  );

  it.effect(
    "enforces row count, per-row byte, and cumulative snapshot bounds on read and commit",
    () =>
      Effect.gen(function* () {
        const expected = new LibraryPersistenceError({ reason: "corrupt" });
        const maxRowBase64Length = Math.ceil(MAX_LIBRARY_ROW_BYTES / 3) * 4;
        const maxSnapshotBase64Length =
          Math.ceil(MAX_LIBRARY_SNAPSHOT_BYTES / 3) * 4;

        // 16 MiB base64 string (16_777_216 % 3 === 1 -> ends with "==").
        // Replacing trailing "==" with "A=" or "AA" yields 16 MiB + 1 or + 2 bytes at the exact max base64 length.
        const exactMaxRowBase64 = `${"A".repeat(maxRowBase64Length - 2)}==`;
        const overMaxRowByOneByteBase64 = `${"A".repeat(maxRowBase64Length - 1)}=`;
        const overMaxRowByTwoBytesBase64 = "A".repeat(maxRowBase64Length);
        const overMaxRowLengthBase64 = "A".repeat(maxRowBase64Length + 4);
        const overMaxSnapshotByOneByteBase64 = `${"A".repeat(maxSnapshotBase64Length - 1)}=`;

        let inspectedOversizedRow = false;
        const overRowCount = Array.from(
          { length: MAX_LIBRARY_ROW_COUNT + 1 },
          () =>
            Object.defineProperty({}, "id", {
              get() {
                inspectedOversizedRow = true;
                return FERRY_GUEST_ID;
              },
            }),
        );

        const boundedReadFailures: ReadonlyArray<unknown> = [
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: overRowCount,
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [
              {
                id: FERRY_GUEST_ID,
                rank: 1,
                bodyBase64: overMaxRowLengthBase64,
              },
            ],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [
              {
                id: FERRY_GUEST_ID,
                rank: 1,
                bodyBase64: overMaxRowByOneByteBase64,
              },
            ],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [
              {
                id: FERRY_GUEST_ID,
                rank: 1,
                bodyBase64: overMaxRowByTwoBytesBase64,
              },
            ],
          },
          {
            version: 1,
            kind: "sqlite",
            userVersion: 1,
            revision: 0,
            rows: [
              ...Array.from({ length: 4 }, (_, index) => ({
                id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
                rank: 5 - index,
                bodyBase64: exactMaxRowBase64,
              })),
              {
                id: "00000000-0000-4000-8000-000000000004",
                rank: 1,
                bodyBase64: "AA==",
              },
            ],
          },
          {
            version: 1,
            kind: "legacyJson",
            userVersion: 0,
            revision: 0,
            payloadBase64: overMaxSnapshotByOneByteBase64,
          },
        ];

        for (const reply of boundedReadFailures) {
          const err = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return yield* Effect.flip(persistence.read);
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: async () => reply,
                commitLibrary: async () => ({
                  version: 1,
                  kind: "committed",
                  revision: 1,
                }),
              }),
            ),
          );
          expect(err).toEqual(expected);
        }
        expect(inspectedOversizedRow).toBe(false);

        let nativeCommits = 0;
        const sixteenMiB = new Uint8Array(MAX_LIBRARY_ROW_BYTES);
        const boundedCommitFailures: ReadonlyArray<LibraryCommitRequest> = [
          {
            _tag: "upsert",
            expectedRevision: StoreRevision.make(0),
            rows: [{ id: FERRY_GUEST_ID, rank: 1, body: new Uint8Array(0) }],
          },
          {
            _tag: "upsert",
            expectedRevision: StoreRevision.make(0),
            rows: [
              {
                id: FERRY_GUEST_ID,
                rank: 1,
                body: new Uint8Array(MAX_LIBRARY_ROW_BYTES + 1),
              },
            ],
          },
          {
            _tag: "migrate",
            expectedRevision: StoreRevision.make(0),
            rows: Array.from({ length: 5 }, (_, index) => ({
              id: StoryId.make(
                `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              ),
              rank: 5 - index,
              body: sixteenMiB,
            })),
          },
          {
            _tag: "migrate",
            expectedRevision: StoreRevision.make(0),
            rows: Array.from({ length: MAX_LIBRARY_ROW_COUNT + 1 }, () => ({
              id: FERRY_GUEST_ID,
              rank: 1,
              body: new Uint8Array([1]),
            })),
          },
          ...[
            -0,
            1.5,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.MAX_SAFE_INTEGER + 1,
            -(Number.MAX_SAFE_INTEGER + 1),
          ].map((badRank): LibraryCommitRequest => ({
            _tag: "upsert",
            expectedRevision: StoreRevision.make(0),
            rows: [
              {
                id: FERRY_GUEST_ID,
                rank: badRank,
                body: new Uint8Array([1]),
              },
            ],
          })),
        ];

        for (const request of boundedCommitFailures) {
          const err = yield* Effect.gen(function* () {
            const persistence = yield* LibraryPersistence;
            return yield* Effect.flip(persistence.commit(request));
          }).pipe(
            Effect.provide(
              storeLayer({
                readLibrary: async () => ({
                  version: 1,
                  kind: "sqlite",
                  userVersion: 1,
                  revision: 0,
                  rows: [],
                }),
                commitLibrary: async () => {
                  nativeCommits += 1;
                  return { version: 1, kind: "committed", revision: 1 };
                },
              }),
            ),
          );
          expect(err).toEqual(expected);
        }
        expect(nativeCommits).toBe(0);
      }),
  );

  it.effect(
    "handles interrupted callers on read and commit without hanging or unhandled rejections, and respects uninterruptible commits",
    () =>
      Effect.gen(function* () {
        let unhandledRejections = 0;
        const onUnhandledRejection = () => {
          unhandledRejections += 1;
        };
        process.on("unhandledRejection", onUnhandledRejection);

        yield* Effect.ensuring(
          Effect.gen(function* () {
            const readStarted = yield* Deferred.make<void>();
            const commitStarted = yield* Deferred.make<void>();
            const uninterruptibleStarted = yield* Deferred.make<void>();
            let resolveRead: ((value: unknown) => void) | undefined;
            let rejectCommit: ((reason: unknown) => void) | undefined;
            let resolveUninterruptible: ((value: unknown) => void) | undefined;
            let readCalls = 0;
            let commitCalls = 0;

            const nativeModule = {
              readLibrary: () => {
                readCalls += 1;
                if (readCalls === 1) {
                  Deferred.doneUnsafe(readStarted, Effect.void);
                  return new Promise<unknown>((resolve) => {
                    resolveRead = resolve;
                  });
                }
                return Promise.resolve({
                  version: 1,
                  kind: "sqlite",
                  userVersion: 1,
                  revision: 1,
                  rows: [],
                });
              },
              commitLibrary: () => {
                commitCalls += 1;
                if (commitCalls === 1) {
                  Deferred.doneUnsafe(commitStarted, Effect.void);
                  return new Promise<unknown>((_resolve, reject) => {
                    rejectCommit = reject;
                  });
                }
                Deferred.doneUnsafe(uninterruptibleStarted, Effect.void);
                return new Promise<unknown>((resolve) => {
                  resolveUninterruptible = resolve;
                });
              },
            };

            yield* Effect.gen(function* () {
              const persistence = yield* LibraryPersistence;

              const readFiber = yield* Effect.forkScoped(persistence.read);
              yield* Deferred.await(readStarted);
              yield* Fiber.interrupt(readFiber);
              const readExit = yield* Fiber.await(readFiber);
              expect(
                Exit.isFailure(readExit) && Cause.hasInterrupts(readExit.cause),
              ).toBe(true);

              resolveRead?.({
                version: 1,
                kind: "sqlite",
                userVersion: 1,
                revision: 99,
                rows: [],
              });
              yield* Effect.yieldNow;

              const commitFiber = yield* Effect.forkScoped(
                persistence.commit({
                  _tag: "upsert",
                  expectedRevision: StoreRevision.make(0),
                  rows: [],
                }),
              );
              yield* Deferred.await(commitStarted);
              yield* Fiber.interrupt(commitFiber);
              const commitExit = yield* Fiber.await(commitFiber);
              expect(
                Exit.isFailure(commitExit) &&
                  Cause.hasInterrupts(commitExit.cause),
              ).toBe(true);

              rejectCommit?.(new Error("late-native-rejection"));
              yield* Effect.yieldNow;

              // Subsequent read still works cleanly after interrupted operations.
              expect(yield* persistence.read).toEqual({
                _tag: "sqlite",
                userVersion: 1,
                revision: StoreRevision.make(1),
                rows: [],
              });

              // Uninterruptible commit (as used by ReadingLibrary) completes before interrupting.
              let observedRevision: number | undefined;
              const guardedFiber = yield* Effect.forkScoped(
                Effect.uninterruptible(
                  persistence
                    .commit({
                      _tag: "upsert",
                      expectedRevision: StoreRevision.make(1),
                      rows: [],
                    })
                    .pipe(
                      Effect.tap((committed) =>
                        Effect.sync(() => {
                          observedRevision = committed.revision;
                        }),
                      ),
                    ),
                ),
              );
              yield* Deferred.await(uninterruptibleStarted);
              const interruptFiber = yield* Effect.forkScoped(
                Fiber.interrupt(guardedFiber),
              );
              yield* Effect.yieldNow;
              expect(observedRevision).toBeUndefined();

              resolveUninterruptible?.({
                version: 1,
                kind: "committed",
                revision: 2,
              });
              yield* Fiber.join(interruptFiber);
              expect(observedRevision).toBe(2);
            }).pipe(Effect.provide(storeLayer(nativeModule)), Effect.scoped);

            yield* Effect.promise(
              () => new Promise<void>((resolve) => setImmediate(resolve)),
            );
            expect(unhandledRejections).toBe(0);
          }),
          Effect.sync(() => {
            process.off("unhandledRejection", onUnhandledRejection);
          }),
        );
      }),
  );

  it.effect.prop(
    "round-trips arbitrary bytes, original StoryId spelling, and SwiftInt rank through the wire boundary",
    [
      Schema.Array(
        Schema.Struct({
          id: StoryId,
          rank: Schema.Int.check(
            Schema.isGreaterThanOrEqualTo(-1_000_000),
            Schema.isLessThanOrEqualTo(1_000_000),
          ),
          bytes: Schema.Array(
            Schema.Int.check(
              Schema.isGreaterThanOrEqualTo(0),
              Schema.isLessThanOrEqualTo(255),
            ),
          ).check(Schema.isMinLength(1), Schema.isMaxLength(128)),
        }),
      ).check(Schema.isMaxLength(8)),
    ],
    ([generated]) => {
      const uniqueRows = Array.from(
        new Map(
          generated.map((item) => [
            item.id.toLowerCase(),
            {
              id: item.id,
              rank: item.rank,
              body: new Uint8Array(item.bytes),
            },
          ]),
        ).values(),
      );
      const fake = makeFakeNativeLibraryModule({
        kind: "sqlite",
        userVersion: 1,
        revision: 0,
        rows: [],
      });

      return Effect.gen(function* () {
        const persistence = yield* LibraryPersistence;
        const committed = yield* persistence.commit({
          _tag: "upsert",
          expectedRevision: StoreRevision.make(0),
          rows: uniqueRows,
        });
        expect(committed.revision).toBe(1);

        const snapshot = yield* persistence.read;
        expect(snapshot).toEqual({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: uniqueRows,
        });
      }).pipe(Effect.provide(storeLayer(fake.module)));
    },
  );

  it.effect(
    "integrates with ReadingLibraryLive for legacy migration, lowercase ID updates, and unsupported revision preservation",
    () =>
      Effect.gen(function* () {
        // 1. Legacy Library.json migration through NativeLibraryStoreLive.
        const legacyFake = makeFakeNativeLibraryModule({
          kind: "legacyJson",
          userVersion: 0,
          revision: 0,
          payloadBase64: Base64.encode(FIXTURE_BYTES),
        });
        const legacyLayer = ReadingLibraryLive.pipe(
          Layer.provide(storeLayer(legacyFake.module)),
        );

        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          const listed = yield* library.list;
          expect(listed.revision).toBe(1);
          expect(listed.stories.map((story) => story.id)).toEqual([
            StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678"),
            FERRY_GUEST_ID,
          ]);
          expect(legacyFake.commits).toHaveLength(1);
          expect(legacyFake.stored.has(ACCOUNT_STORY_ID)).toBe(true);
        }).pipe(Effect.provide(legacyLayer), Effect.scoped);

        // 2. Existing lowercase SQLite primary key updates in place preserving exact spelling and rank.
        const lowercaseStory = yield* decodeStory(
          JSON.stringify({ ...FIXTURE_WIRE[1], id: LOWERCASE_GUEST_ID }),
        );
        const encoded = yield* encodeStoredStoryRow(lowercaseStory, 7);
        const sqliteFake = makeFakeNativeLibraryModule({
          kind: "sqlite",
          userVersion: 1,
          revision: 2,
          rows: [
            {
              id: LOWERCASE_GUEST_ID,
              rank: 7,
              bodyBase64: Base64.encode(encoded.body),
            },
          ],
        });
        const sqliteLayer = ReadingLibraryLive.pipe(
          Layer.provide(storeLayer(sqliteFake.module)),
        );

        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          const saved = yield* library.saveNote({
            storyId: LOWERCASE_GUEST_ID,
            paragraphIndex: 0,
            expectedGeneration: StoryGeneration.make(2),
            text: "Margin note preserved on lowercase key",
          });
          expect(saved.revision).toBe(3);

          yield* library.reload;
          const reopened = yield* library.open(LOWERCASE_GUEST_ID);
          expect(reopened.notes["0"]).toBe(
            "Margin note preserved on lowercase key",
          );
          expect(reopened.rank).toBe(7);
          expect(sqliteFake.commits).toHaveLength(1);
          const committedRow = sqliteFake.commits[0]?.rows[0];
          expect(committedRow?.id).toBe(LOWERCASE_GUEST_ID);
          expect(committedRow?.rank).toBe(7);
        }).pipe(Effect.provide(sqliteLayer), Effect.scoped);

        // 3. Newer userVersion returned by native passes through to StoryCodec as unsupported_revision.
        const newerLayer = ReadingLibraryLive.pipe(
          Layer.provide(
            storeLayer({
              readLibrary: async () => ({
                version: 1,
                kind: "sqlite",
                userVersion: 2,
                revision: 0,
                rows: [],
              }),
              commitLibrary: async () => ({
                version: 1,
                kind: "error",
                code: "unsupported_revision",
              }),
            }),
          ),
        );
        const unsupportedErr = yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          return yield* Effect.flip(library.list);
        }).pipe(Effect.provide(newerLayer), Effect.scoped);
        expect(unsupportedErr).toEqual(
          new LibraryPersistenceError({ reason: "unsupported_revision" }),
        );
      }),
  );
});
