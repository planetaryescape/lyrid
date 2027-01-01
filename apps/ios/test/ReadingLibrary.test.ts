import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Match, Schema, Stream } from "effect";
import {
  type LibraryEvent,
  StoryGeneration,
} from "../src/library/LibraryModels";
import {
  type LibraryCommitRequest,
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  type LibraryStoreSnapshot,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import {
  decodeStory,
  encodeStoredStoryRow,
  type Story,
} from "../src/story/StoryCodec";
import { StoryId, SwiftUuid } from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(SWIFT_FIXTURE_PATH));
const FIXTURE_WIRE = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(new TextDecoder().decode(FIXTURE_BYTES)));

const MINIMAL_GUEST_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const ACCOUNT_TWIN_ID = StoryId.make("C2345678-9ABC-4DEF-8012-3456789ABCDE");
const UNKNOWN_STORY_ID = StoryId.make("FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF");

interface FakeCommitHook {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

interface InMemoryLibraryStore {
  readonly layer: Layer.Layer<LibraryPersistence>;
  readonly commits: Array<LibraryCommitRequest>;
  readonly rows: () => ReadonlyMap<string, PersistedStoryRow>;
  readonly legacyBytes: () => Uint8Array | undefined;
  readonly userVersion: () => number;
  readonly setReadFailure: (
    reason: LibraryPersistenceFailureReason | undefined,
  ) => void;
  readonly setCommitFailure: (
    reason: LibraryPersistenceFailureReason | undefined,
  ) => void;
  readonly setCommitRevisionOverride: (revision: number | undefined) => void;
  readonly bumpRevisionExternally: () => StoreRevision;
  readonly setNextCommitHook: (hook: FakeCommitHook | undefined) => void;
}

function makeInMemoryLibraryStore(
  initial: LibraryStoreSnapshot,
): InMemoryLibraryStore {
  let mode: "sqlite" | "legacyJson" = initial._tag;
  let version = initial.userVersion;
  let currentRevision = initial.revision;
  const legacyPayload =
    initial._tag === "legacyJson" ? new Uint8Array(initial.payload) : undefined;
  let readFailure: LibraryPersistenceFailureReason | undefined = undefined;
  let commitFailure: LibraryPersistenceFailureReason | undefined = undefined;
  let commitRevisionOverride: number | undefined = undefined;
  let nextCommitHook: FakeCommitHook | undefined = undefined;

  const storedRows = new Map<string, PersistedStoryRow>();
  if (initial._tag === "sqlite") {
    for (const row of initial.rows) {
      storedRows.set(row.id, {
        id: row.id,
        rank: row.rank,
        body: new Uint8Array(row.body),
      });
    }
  }
  const commits: Array<LibraryCommitRequest> = [];

  const readStore = Effect.fn("InMemoryLibraryPersistence.read")(function* () {
    if (readFailure !== undefined) {
      return yield* new LibraryPersistenceError({ reason: readFailure });
    }
    if (mode === "legacyJson") {
      return {
        _tag: "legacyJson" as const,
        userVersion: version,
        revision: currentRevision,
        payload: new Uint8Array(legacyPayload ?? new Uint8Array()),
      };
    }
    return {
      _tag: "sqlite" as const,
      userVersion: version,
      revision: currentRevision,
      rows: Array.from(storedRows.values(), (row) => ({
        id: row.id,
        rank: row.rank,
        body: new Uint8Array(row.body),
      })),
    };
  });

  const commitStore = Effect.fn("InMemoryLibraryPersistence.commit")(function* (
    request: LibraryCommitRequest,
  ) {
    const hook = nextCommitHook;
    nextCommitHook = undefined;
    if (hook !== undefined) {
      yield* Deferred.succeed(hook.entered, undefined);
      yield* Deferred.await(hook.release);
    }
    commits.push(request);
    if (commitFailure !== undefined) {
      return yield* new LibraryPersistenceError({ reason: commitFailure });
    }
    if (request.expectedRevision !== currentRevision) {
      return yield* new LibraryPersistenceError({ reason: "stale_commit" });
    }
    yield* Match.value(request).pipe(
      Match.tagsExhaustive({
        migrate: ({ rows }) =>
          Effect.gen(function* () {
            if (version !== 0 || storedRows.size > 0) {
              return yield* new LibraryPersistenceError({
                reason: "corrupt",
              });
            }
            for (const row of rows) {
              storedRows.set(row.id, {
                id: row.id,
                rank: row.rank,
                body: new Uint8Array(row.body),
              });
            }
            mode = "sqlite";
            version = 1;
          }),
        upsert: ({ rows }) =>
          Effect.gen(function* () {
            if (version !== 1) {
              return yield* new LibraryPersistenceError({
                reason: "corrupt",
              });
            }
            for (const row of rows) {
              storedRows.set(row.id, {
                id: row.id,
                rank: row.rank,
                body: new Uint8Array(row.body),
              });
            }
          }),
      }),
    );
    const reportedRevision =
      commitRevisionOverride !== undefined
        ? StoreRevision.make(commitRevisionOverride, {
            disableChecks: true,
          })
        : StoreRevision.make(currentRevision + 1, { disableChecks: true });
    if (commitRevisionOverride === undefined) {
      currentRevision = reportedRevision;
    }
    return { revision: reportedRevision };
  });

  const service = LibraryPersistence.of({
    read: readStore(),
    commit: commitStore,
  });

  return {
    layer: Layer.succeed(LibraryPersistence, service),
    commits,
    rows: () => storedRows,
    legacyBytes: () => legacyPayload,
    userVersion: () => version,
    setReadFailure: (reason) => {
      readFailure = reason;
    },
    setCommitFailure: (reason) => {
      commitFailure = reason;
    },
    setCommitRevisionOverride: (revision) => {
      commitRevisionOverride = revision;
    },
    bumpRevisionExternally: () => {
      currentRevision = StoreRevision.make(currentRevision + 1, {
        disableChecks: true,
      });
      return currentRevision;
    },
    setNextCommitHook: (hook) => {
      nextCommitHook = hook;
    },
  };
}

const seedFixtureSqliteStore = Effect.gen(function* () {
  const [minimalWire, ferryWire, accountWire] = FIXTURE_WIRE;
  const minimal = yield* decodeStory(JSON.stringify(minimalWire));
  const ferry = yield* decodeStory(JSON.stringify(ferryWire));
  const account = yield* decodeStory(JSON.stringify(accountWire));
  const twin = yield* decodeStory(
    JSON.stringify({ ...accountWire, id: ACCOUNT_TWIN_ID }),
  );

  const rows = yield* Effect.all([
    encodeStoredStoryRow(minimal, 10),
    encodeStoredStoryRow(twin, 25),
    encodeStoredStoryRow(account, 35),
    encodeStoredStoryRow(ferry, 40),
  ]);

  return makeInMemoryLibraryStore({
    _tag: "sqlite",
    userVersion: 1,
    revision: StoreRevision.make(3),
    rows,
  });
});

const runWithStore = <A, E>(
  store: InMemoryLibraryStore,
  effect: Effect.Effect<A, E, ReadingLibrary>,
) =>
  effect.pipe(
    Effect.provide(ReadingLibraryLive.pipe(Layer.provide(store.layer))),
  );

describe("ReadingLibrary", () => {
  it.effect(
    "projects only guest stories in rank DESC order while hiding account copies and twins",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const snapshot = yield* library.list;

            expect(snapshot.revision).toBe(3);
            expect(
              snapshot.stories.map((story) => ({
                id: story.id,
                title: story.title,
                rank: story.rank,
                generation: story.generation,
                paragraphCount: story.paragraphCount,
                noteCount: story.noteCount,
              })),
            ).toEqual([
              {
                id: FERRY_GUEST_ID,
                title: "The Ferry at Dawn",
                rank: 40,
                generation: 3,
                paragraphCount: 7,
                noteCount: 1,
              },
              {
                id: MINIMAL_GUEST_ID,
                title: "Minimal Guest",
                rank: 10,
                generation: 3,
                paragraphCount: 0,
                noteCount: 0,
              },
            ]);

            expect(
              (yield* Effect.flip(library.open(ACCOUNT_STORY_ID)))._tag,
            ).toBe("Library.StoryNotFound");
            expect(
              (yield* Effect.flip(library.open(ACCOUNT_TWIN_ID)))._tag,
            ).toBe("Library.StoryNotFound");
            expect(
              (yield* Effect.flip(library.open(UNKNOWN_STORY_ID)))._tag,
            ).toBe("Library.StoryNotFound");

            const ferry = yield* library.open(FERRY_GUEST_ID);
            expect(ferry.rank).toBe(40);
            expect(ferry.generation).toBe(3);
            expect(ferry.notes).toEqual({
              "1": "Second lowercase tea after astral clef",
            });
            const firstLine = ferry.paragraphs[0] ?? "";
            const emojiSpan = ferry.looks?.["0"]?.spans[0];
            expect(
              emojiSpan
                ? firstLine.slice(
                    emojiSpan.start,
                    emojiSpan.start + emojiSpan.length,
                  )
                : undefined,
            ).toBe("clear 👋 water");
            const astralMark = ferry.ink?.get(
              SwiftUuid.make("11111111-1111-4111-8111-111111111111"),
            );
            expect(
              astralMark
                ? (ferry.paragraphs[1] ?? "").slice(
                    astralMark.offset,
                    astralMark.offset + astralMark.text.length,
                  )
                : undefined,
            ).toBe("tea");
          }),
        );
      }),
  );

  it.effect(
    "durably saves and reopens guest notes while preserving rank, UTF-16 anchors, non-projected fields, and untouched hidden rows",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;
        const minimalBefore = new Uint8Array(
          store.rows().get(MINIMAL_GUEST_ID)?.body ?? new Uint8Array(),
        );
        const accountBefore = new Uint8Array(
          store.rows().get(ACCOUNT_STORY_ID)?.body ?? new Uint8Array(),
        );
        const twinBefore = new Uint8Array(
          store.rows().get(ACCOUNT_TWIN_ID)?.body ?? new Uint8Array(),
        );

        const saved = yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const opened = yield* library.open(FERRY_GUEST_ID);

            const firstSave = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              expectedGeneration: opened.generation,
              text: "Watch the ferry wake 👋",
            });
            expect(firstSave).toEqual({
              _tag: "SavedOnDevice",
              revision: 4,
              generation: 4,
            });

            const secondSave = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              expectedGeneration: firstSave.generation,
              text: "",
            });
            expect(secondSave).toEqual({
              _tag: "SavedOnDevice",
              revision: 5,
              generation: 5,
            });

            // Unchanged text is a no-op with no extra persistence commit.
            const noopSave = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              expectedGeneration: secondSave.generation,
              text: "Watch the ferry wake 👋",
            });
            expect(noopSave).toEqual(secondSave);
            return secondSave;
          }),
        );

        expect(store.commits).toHaveLength(2);
        for (const commit of store.commits) {
          expect(commit._tag).toBe("upsert");
          expect(commit.rows).toHaveLength(1);
          expect(commit.rows[0]?.id).toBe(FERRY_GUEST_ID);
          expect(commit.rows[0]?.rank).toBe(40);
        }

        // Untouched guest, hidden account, and twin rows remain byte-for-byte identical.
        expect(store.rows().get(MINIMAL_GUEST_ID)?.rank).toBe(10);
        expect(store.rows().get(MINIMAL_GUEST_ID)?.body).toEqual(minimalBefore);
        expect(store.rows().get(ACCOUNT_STORY_ID)?.rank).toBe(35);
        expect(store.rows().get(ACCOUNT_STORY_ID)?.body).toEqual(accountBefore);
        expect(store.rows().get(ACCOUNT_TWIN_ID)?.rank).toBe(25);
        expect(store.rows().get(ACCOUNT_TWIN_ID)?.body).toEqual(twinBefore);

        // Simulated process relaunch with a fresh ReadingLibraryLive over the same store.
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const reopened = yield* ReadingLibrary;
            const list = yield* reopened.list;
            expect(list.revision).toBe(saved.revision);
            expect(list.stories[0]?.noteCount).toBe(1);

            const ferry = yield* reopened.open(FERRY_GUEST_ID);
            expect(ferry.generation).toBe(saved.generation);
            expect(ferry.notes).toEqual({ "0": "Watch the ferry wake 👋" });
            expect("1" in ferry.notes).toBe(false);
          }),
        );

        // Full persisted Story retains all non-projected fields and UTF-16 anchors verbatim.
        const persistedFerry = yield* decodeStory(
          store.rows().get(FERRY_GUEST_ID)?.body ?? new Uint8Array(),
        );
        const originalFerry = yield* decodeStory(
          JSON.stringify(FIXTURE_WIRE[1]),
        );
        expect(persistedFerry).toEqual({
          ...originalFerry,
          notes: { "0": "Watch the ferry wake 👋" },
        });
      }),
  );

  it.effect(
    "matches lowercase story IDs case-insensitively while writing uppercase SQLite row keys",
    () =>
      Effect.gen(function* () {
        const lowercaseId = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
        const lowercaseWire = { ...FIXTURE_WIRE[1], id: lowercaseId };
        const story = yield* decodeStory(JSON.stringify(lowercaseWire));
        const row = yield* encodeStoredStoryRow(story, 7);
        const store = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: [row],
        });

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const opened = yield* library.open(FERRY_GUEST_ID);
            expect(opened.id).toBe(lowercaseId);

            yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 2,
              expectedGeneration: opened.generation,
              text: "Case-insensitive lookup",
            });
          }),
        );

        expect(store.commits).toHaveLength(1);
        expect(store.commits[0]?.rows[0]?.id).toBe(lowercaseId.toUpperCase());
        const persisted = yield* decodeStory(
          store.rows().get(lowercaseId.toUpperCase())?.body ?? new Uint8Array(),
        );
        expect(persisted.id).toBe(lowercaseId);
        expect(persisted.notes["2"]).toBe("Case-insensitive lookup");
      }),
  );

  it.effect(
    "migrates legacy Library.json revision 0 without modifying legacy bytes and accepts an empty revision 0 SQLite store",
    () =>
      Effect.gen(function* () {
        const store = makeInMemoryLibraryStore({
          _tag: "legacyJson",
          userVersion: 0,
          revision: StoreRevision.make(0),
          payload: FIXTURE_BYTES,
        });

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const snapshot = yield* library.list;
            expect(snapshot.revision).toBe(1);
            expect(
              snapshot.stories.map((story) => [story.id, story.rank]),
            ).toEqual([
              [MINIMAL_GUEST_ID, 3],
              [FERRY_GUEST_ID, 2],
            ]);
          }),
        );

        expect(store.userVersion()).toBe(1);
        expect(store.legacyBytes()).toEqual(FIXTURE_BYTES);
        expect(store.commits).toHaveLength(1);
        expect(store.commits[0]?._tag).toBe("migrate");
        expect(store.commits[0]?.rows.map((row) => [row.id, row.rank])).toEqual(
          [
            [MINIMAL_GUEST_ID, 3],
            [FERRY_GUEST_ID, 2],
            [ACCOUNT_STORY_ID, 1],
          ],
        );

        // Fresh reopen reads migrated SQLite v1 with no additional migration commit.
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const snapshot = yield* library.list;
            expect(snapshot.stories.map((story) => story.id)).toEqual([
              MINIMAL_GUEST_ID,
              FERRY_GUEST_ID,
            ]);
            const hidden = yield* Effect.flip(library.open(ACCOUNT_STORY_ID));
            expect(hidden._tag).toBe("Library.StoryNotFound");
          }),
        );
        expect(store.commits).toHaveLength(1);

        // Empty revision 0 SQLite opens cleanly without writing.
        const emptyStore = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 0,
          revision: StoreRevision.make(0),
          rows: [],
        });
        yield* runWithStore(
          emptyStore,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            expect(yield* library.list).toEqual({ revision: 0, stories: [] });
          }),
        );
        expect(emptyStore.commits).toHaveLength(0);
      }),
  );

  it.effect(
    "surfaces corrupt input and unsupported revisions without leaking private text, blocks writes, and recovers on reload",
    () =>
      Effect.gen(function* () {
        const secret = "private-sentinel-margin-8842";
        const baseStory = FIXTURE_WIRE[0];
        const excessKeyRow: PersistedStoryRow = {
          id: MINIMAL_GUEST_ID,
          rank: 1,
          body: new TextEncoder().encode(
            JSON.stringify({ ...baseStory, title: secret, [secret]: 1 }),
          ),
        };
        const validStory = yield* decodeStory(JSON.stringify(FIXTURE_WIRE[1]));
        const validRow = yield* encodeStoredStoryRow(validStory, 5);

        const failureCases: ReadonlyArray<{
          readonly snapshot: LibraryStoreSnapshot;
          readonly expected: LibraryPersistenceFailureReason;
        }> = [
          {
            snapshot: {
              _tag: "sqlite",
              userVersion: 1,
              revision: StoreRevision.make(0),
              rows: [
                {
                  id: MINIMAL_GUEST_ID,
                  rank: 1,
                  body: new Uint8Array(64).fill(0x07),
                },
              ],
            },
            expected: "corrupt",
          },
          {
            snapshot: {
              _tag: "sqlite",
              userVersion: 1,
              revision: StoreRevision.make(0),
              rows: [excessKeyRow],
            },
            expected: "corrupt",
          },
          {
            snapshot: {
              _tag: "sqlite",
              userVersion: 0,
              revision: StoreRevision.make(0),
              rows: [validRow],
            },
            expected: "corrupt",
          },
          {
            snapshot: {
              _tag: "legacyJson",
              userVersion: 0,
              revision: StoreRevision.make(0),
              payload: new TextEncoder().encode(
                JSON.stringify([FIXTURE_WIRE[0], FIXTURE_WIRE[0]]),
              ),
            },
            expected: "corrupt",
          },
          {
            snapshot: {
              _tag: "sqlite",
              userVersion: 2,
              revision: StoreRevision.make(0),
              rows: [validRow],
            },
            expected: "unsupported_revision",
          },
          {
            snapshot: {
              _tag: "sqlite",
              userVersion: -1,
              revision: StoreRevision.make(0),
              rows: [],
            },
            expected: "unsupported_revision",
          },
        ];

        for (const testCase of failureCases) {
          const store = makeInMemoryLibraryStore(testCase.snapshot);
          yield* runWithStore(
            store,
            Effect.gen(function* () {
              const library = yield* ReadingLibrary;
              const listFailure = yield* Effect.flip(library.list);
              expect(listFailure).toEqual(
                new LibraryPersistenceError({ reason: testCase.expected }),
              );
              expect(String(listFailure)).not.toContain(secret);

              expect(yield* Effect.flip(library.open(FERRY_GUEST_ID))).toEqual(
                listFailure,
              );
              expect(
                yield* Effect.flip(
                  library.saveNote({
                    storyId: FERRY_GUEST_ID,
                    paragraphIndex: 0,
                    expectedGeneration: StoryGeneration.make(0),
                    text: "Must be blocked",
                  }),
                ),
              ).toEqual(listFailure);
            }),
          );
          expect(store.commits).toHaveLength(0);
        }

        // Recovery after underlying storage becomes readable again.
        const recoverableStore = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: [validRow],
        });
        recoverableStore.setReadFailure("unavailable");

        yield* runWithStore(
          recoverableStore,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            expect(yield* Effect.flip(library.list)).toEqual(
              new LibraryPersistenceError({ reason: "unavailable" }),
            );

            recoverableStore.setReadFailure(undefined);
            const recovered = yield* library.reload;
            expect(recovered.stories.map((story) => story.id)).toEqual([
              FERRY_GUEST_ID,
            ]);
          }),
        );
      }),
  );

  it.effect(
    "preserves prior committed state on failed writes and allows clean retry or reload",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const before = yield* library.open(FERRY_GUEST_ID);

            store.setCommitFailure("disk_full");
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: before.generation,
                  text: "Unsaved draft",
                }),
              ),
            ).toEqual(new LibraryPersistenceError({ reason: "disk_full" }));

            // Committed state and generation remain untouched after disk_full.
            const afterFail = yield* library.open(FERRY_GUEST_ID);
            expect(afterFail.generation).toBe(before.generation);
            expect(afterFail.notes).toEqual(before.notes);

            // Clearing disk_full lets the caller retry cleanly with the same generation.
            store.setCommitFailure(undefined);
            const retried = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              expectedGeneration: before.generation,
              text: "Retried draft",
            });
            expect(retried).toEqual({
              _tag: "SavedOnDevice",
              revision: 4,
              generation: 4,
            });

            // Non-advancing commit revision from a faulty persistence boundary fails closed.
            store.setCommitRevisionOverride(4);
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: retried.generation,
                  text: "Rejected revision",
                }),
              ),
            ).toEqual(new LibraryPersistenceError({ reason: "corrupt" }));
            store.setCommitRevisionOverride(undefined);

            // External store revision bump surfaces stale_commit until reload.
            store.bumpRevisionExternally();
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: retried.generation,
                  text: "Stale write",
                }),
              ),
            ).toEqual(new LibraryPersistenceError({ reason: "stale_commit" }));

            yield* library.reload;
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: retried.generation,
                  text: "Old editor generation",
                }),
              ),
            ).toEqual(new LibraryPersistenceError({ reason: "stale_commit" }));

            const refreshed = yield* library.open(FERRY_GUEST_ID);
            const savedAfterReload = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              expectedGeneration: refreshed.generation,
              text: "Fresh editor save",
            });
            expect(savedAfterReload._tag).toBe("SavedOnDevice");
          }),
        );
      }),
  );

  it.effect(
    "rejects out-of-bounds paragraph anchors without touching persistence",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const minimal = yield* library.open(MINIMAL_GUEST_ID);
            const ferry = yield* library.open(FERRY_GUEST_ID);

            for (const attempt of [
              {
                storyId: MINIMAL_GUEST_ID,
                paragraphIndex: 0,
                expectedGeneration: minimal.generation,
              },
              {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: ferry.paragraphs.length,
                expectedGeneration: ferry.generation,
              },
              {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: -1,
                expectedGeneration: ferry.generation,
              },
            ]) {
              const failure = yield* Effect.flip(
                library.saveNote({ ...attempt, text: "Invalid anchor" }),
              );
              expect(failure._tag).toBe("Library.InvalidAnchor");
            }
          }),
        );

        expect(store.commits).toHaveLength(0);
      }),
  );

  it.effect(
    "serializes concurrent saves deterministically and fences stale same-story writers",
    () =>
      Effect.gen(function* () {
        const secondGuestId = StoryId.make(
          "12345678-1234-4123-8123-1234567890AB",
        );
        const ferry = yield* decodeStory(JSON.stringify(FIXTURE_WIRE[1]));
        const secondGuest = yield* decodeStory(
          JSON.stringify({
            ...FIXTURE_WIRE[0],
            id: secondGuestId,
            title: "Second Guest",
            paragraphs: ["First line."],
          }),
        );
        const store = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(0),
          rows: yield* Effect.all([
            encodeStoredStoryRow(ferry, 20),
            encodeStoredStoryRow(secondGuest, 10),
          ]),
        });

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const openedFerry = yield* library.open(FERRY_GUEST_ID);
            const openedSecond = yield* library.open(secondGuestId);

            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            store.setNextCommitHook({ entered, release });

            const firstFiber = yield* Effect.forkChild(
              library.saveNote({
                storyId: FERRY_GUEST_ID,
                paragraphIndex: 0,
                expectedGeneration: openedFerry.generation,
                text: "First writer wins",
              }),
            );
            yield* Deferred.await(entered);

            const conflictingFiber = yield* Effect.forkChild(
              Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: openedFerry.generation,
                  text: "Stale competing writer",
                }),
              ),
            );
            const otherStoryFiber = yield* Effect.forkChild(
              library.saveNote({
                storyId: secondGuestId,
                paragraphIndex: 0,
                expectedGeneration: openedSecond.generation,
                text: "Independent guest story note",
              }),
            );

            yield* Deferred.succeed(release, undefined);

            expect(yield* Fiber.join(firstFiber)).toEqual({
              _tag: "SavedOnDevice",
              revision: 1,
              generation: 1,
            });
            expect(yield* Fiber.join(conflictingFiber)).toEqual(
              new LibraryPersistenceError({ reason: "stale_commit" }),
            );
            expect(yield* Fiber.join(otherStoryFiber)).toEqual({
              _tag: "SavedOnDevice",
              revision: 2,
              generation: 2,
            });

            expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
              "First writer wins",
            );
            expect((yield* library.open(secondGuestId)).notes["0"]).toBe(
              "Independent guest story note",
            );
          }),
        );
      }),
  );

  it.effect(
    "strips non-matching scripture noteRow quotes on write while keeping matching quotes",
    () =>
      Effect.gen(function* () {
        const accountFixture = yield* decodeStory(
          JSON.stringify(FIXTURE_WIRE[2]),
        );
        expect(accountFixture.sync).toBeDefined();
        const fixtureSync = accountFixture.sync;
        if (fixtureSync === undefined) return;
        const { accountID: droppedAccountId, ...withoutAccount } =
          accountFixture;
        expect(droppedAccountId).toBe("synthetic_reader");
        const story: Story = {
          ...withoutAccount,
          id: FERRY_GUEST_ID,
          sync: {
            ...fixtureSync,
            noteRows: [
              {
                _id: "n-match",
                selectedText: "Second verse.",
                contentPlain: "Kept quote",
              },
              {
                _id: "n-leaked",
                selectedText: "Restricted unlicensed text outside story",
                contentPlain: "Strip quote only",
              },
            ],
          },
        };
        const store = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(0),
          rows: [yield* encodeStoredStoryRow(story, 1)],
        });

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const opened = yield* library.open(FERRY_GUEST_ID);
            yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              expectedGeneration: opened.generation,
              text: "Guest margin note",
            });
          }),
        );

        const persisted: Story = yield* decodeStory(
          store.rows().get(FERRY_GUEST_ID)?.body ?? new Uint8Array(),
        );
        expect(persisted.sync?.noteRows).toEqual([
          {
            _id: "n-match",
            selectedText: "Second verse.",
            contentPlain: "Kept quote",
          },
          {
            _id: "n-leaked",
            selectedText: "",
            contentPlain: "Strip quote only",
          },
        ]);
      }),
  );

  it.effect(
    "publishes privacy-safe lifecycle and note-saved events on the changes stream",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;
        const secretNote = "private-note-body-never-in-events";

        const events = yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const collector = yield* Effect.forkChild(
              library.changes.pipe(Stream.take(3), Stream.runCollect),
            );
            yield* Effect.yieldNow;

            const snapshot = yield* library.list;
            const first = snapshot.stories[0];
            expect(first).toBeDefined();
            if (first !== undefined) {
              yield* library.saveNote({
                storyId: first.id,
                paragraphIndex: 0,
                expectedGeneration: first.generation,
                text: secretNote,
              });
            }

            store.setReadFailure("corrupt");
            yield* Effect.flip(library.reload);

            return yield* Fiber.join(collector);
          }),
        );

        const expected: ReadonlyArray<LibraryEvent> = [
          {
            _tag: "Loaded",
            revision: StoreRevision.make(3),
            guestCount: 2,
          },
          {
            _tag: "NoteSaved",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            revision: StoreRevision.make(4),
            generation: StoryGeneration.make(4),
          },
          {
            _tag: "LoadFailed",
            reason: "corrupt",
          },
        ];
        expect(events).toEqual(expected);
        expect(JSON.stringify(events)).not.toContain(secretNote);
        expect(JSON.stringify(events)).not.toContain("The Ferry at Dawn");
      }),
  );
});
