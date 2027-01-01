import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Match, Schema, Stream } from "effect";
import {
  type LibraryEvent,
  LibraryInvalidAnchor,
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
import { LocalAccountKey, localAccountKey } from "../src/library/AccountKey";
import {
  DEFAULT_SERVER_ORIGIN,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { ReaderId } from "../src/identity/ReaderModels";
import { Result } from "effect";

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
const OTHER_READER_STORY_ID = StoryId.make(
  "D3456789-ABCD-4EF0-8123-456789ABCDEF",
);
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
  readonly setNextReadHook: (hook: FakeCommitHook | undefined) => void;
  readonly setNextCommitHook: (hook: FakeCommitHook | undefined) => void;
  readonly loseNextAcknowledgement: () => void;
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
  let nextReadHook: FakeCommitHook | undefined = undefined;
  let nextCommitHook: FakeCommitHook | undefined = undefined;
  let loseAcknowledgement = false;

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
    const hook = nextReadHook;
    nextReadHook = undefined;
    if (hook !== undefined) {
      yield* Deferred.succeed(hook.entered, undefined);
      yield* Deferred.await(hook.release);
    }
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
            const seen = new Set<string>();
            for (const row of rows) {
              const lower = row.id.toLowerCase();
              if (seen.has(lower)) {
                return yield* new LibraryPersistenceError({
                  reason: "corrupt",
                });
              }
              seen.add(lower);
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
              const lower = row.id.toLowerCase();
              for (const existingId of storedRows.keys()) {
                if (
                  existingId.toLowerCase() === lower &&
                  existingId !== row.id
                ) {
                  return yield* new LibraryPersistenceError({
                    reason: "corrupt",
                  });
                }
              }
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
    if (loseAcknowledgement) {
      loseAcknowledgement = false;
      return yield* new LibraryPersistenceError({ reason: "unavailable" });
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
    setNextReadHook: (hook) => {
      nextReadHook = hook;
    },
    setNextCommitHook: (hook) => {
      nextCommitHook = hook;
    },
    loseNextAcknowledgement: () => {
      loseAcknowledgement = true;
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

const accountFixture = Effect.gen(function* () {
  const custom = yield* parseServerOrigin("https://library.example.test:8443");
  const reader = ReaderId.make("synthetic-reader");
  const account = Result.getOrThrow(
    localAccountKey(DEFAULT_SERVER_ORIGIN, reader),
  );
  const other = Result.getOrThrow(localAccountKey(custom, reader));
  const otherReader = Result.getOrThrow(
    localAccountKey(
      DEFAULT_SERVER_ORIGIN,
      ReaderId.make("another-synthetic-reader"),
    ),
  );
  const [, guestWire, accountWire] = FIXTURE_WIRE;
  const rows: Array<PersistedStoryRow> = [];
  for (const [wire, rank] of [
    [guestWire, 100],
    [{ ...accountWire, accountID: account, parted: false }, 70],
    [
      {
        ...accountWire,
        id: ACCOUNT_TWIN_ID,
        accountID: account,
        parted: false,
        title: "hidden twin private title",
      },
      60,
    ],
    [
      { ...accountWire, id: UNKNOWN_STORY_ID, accountID: other, parted: false },
      80,
    ],
    [
      {
        ...accountWire,
        id: OTHER_READER_STORY_ID,
        accountID: otherReader,
        parted: false,
      },
      90,
    ],
  ] as const) {
    const story = yield* decodeStory(JSON.stringify(wire));
    const row = yield* encodeStoredStoryRow(story, rank);
    rows.push({ ...row, id: row.id.toLowerCase() });
  }
  const store = makeInMemoryLibraryStore({
    _tag: "sqlite",
    userVersion: 1,
    revision: StoreRevision.make(3),
    rows,
  });
  return { account, other, otherReader, store, originalRows: rows };
});

describe("account ReadingLibrary", () => {
  it.effect(
    "isolates servers and readers, hides twins, and preserves every untouched row byte",
    () =>
      Effect.gen(function* () {
        const { account, other, otherReader, store, originalRows } =
          yield* accountFixture;
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            expect(
              (yield* Effect.flip(library.listAccount(account))).reason,
            ).toBe("stale_commit");
            yield* library.activate(account);
            expect(
              (yield* library.list).stories.map((story) => story.id),
            ).toEqual([FERRY_GUEST_ID]);
            const listed = yield* library.listAccount(account);
            expect(
              listed.stories.map((story) => [story.id, story.rank]),
            ).toEqual([[ACCOUNT_STORY_ID, 70]]);
            expect(JSON.stringify(listed)).not.toContain(
              "hidden twin private title",
            );
            for (const id of [
              ACCOUNT_TWIN_ID,
              UNKNOWN_STORY_ID,
              FERRY_GUEST_ID,
              OTHER_READER_STORY_ID,
            ]) {
              expect(
                (yield* Effect.flip(library.openAccount(account, id)))._tag,
              ).toBe("Library.StoryNotFound");
            }
            const document = yield* library.openAccount(
              account,
              ACCOUNT_STORY_ID,
            );
            const before = yield* library.unsentChanges(account);
            expect(before.storyCount).toBe(2);
            expect(before.hiddenTwinCount).toBe(1);
            expect(Object.keys(before).sort()).toEqual([
              "accountEpoch",
              "hiddenTwinCount",
              "revision",
              "storyCount",
            ]);
            const saved = yield* library.saveAccountNote(account, {
              storyId: document.id,
              paragraphIndex: 0,
              expectedGeneration: document.generation,
              expectedAccountEpoch: document.accountEpoch,
              text: "private local account note",
            });
            expect(saved._tag).toBe("SavedOnDevice");
            expect(saved.revision).toBe(4);
            const request = store.commits[0];
            expect(request?._tag).toBe("upsert");
            expect(request?.rows.map((row) => [row.id, row.rank])).toEqual([
              [ACCOUNT_STORY_ID.toLowerCase(), 70],
            ]);
            for (const row of originalRows) {
              if (row.id === ACCOUNT_STORY_ID.toLowerCase()) continue;
              expect(store.rows().get(row.id)).toEqual(row);
            }
            const guest = yield* library.open(FERRY_GUEST_ID);
            expect(
              (yield* library.saveNote({
                storyId: guest.id,
                paragraphIndex: 0,
                expectedGeneration: guest.generation,
                text: "guest stays guest",
              })).revision,
            ).toBe(5);
            expect(store.commits[1]?.expectedRevision).toBe(4);
            const persistedAccount = store
              .rows()
              .get(ACCOUNT_STORY_ID.toLowerCase());
            expect(persistedAccount).toBeDefined();
            if (persistedAccount !== undefined) {
              const updated = yield* decodeStory(persistedAccount.body);
              const original = yield* decodeStory(
                originalRows[1]?.body ?? new Uint8Array(),
              );
              expect(updated).toEqual({
                ...original,
                notes: { ...original.notes, "0": "private local account note" },
              });
            }
            yield* library.activate(otherReader);
            expect(
              (yield* library.listAccount(otherReader)).stories.map(
                (story) => story.id,
              ),
            ).toEqual([OTHER_READER_STORY_ID]);
            yield* library.activate(other);
            expect(
              (yield* library.listAccount(other)).stories.map(
                (story) => story.id,
              ),
            ).toEqual([UNKNOWN_STORY_ID]);
            expect(
              (yield* Effect.flip(library.openAccount(other, ACCOUNT_STORY_ID)))
                ._tag,
            ).toBe("Library.StoryNotFound");
            yield* library.activate(null);
            expect((yield* library.list).stories).toHaveLength(1);
            yield* library.activate(account);
            expect(
              yield* Effect.flip(
                library.saveAccountNote(account, {
                  storyId: document.id,
                  paragraphIndex: 0,
                  expectedGeneration: saved.generation,
                  expectedAccountEpoch: document.accountEpoch,
                  text: "stale document",
                }),
              ),
            ).toMatchObject({ reason: "stale_commit" });
            yield* library.reload;
            expect(
              (yield* library.openAccount(account, document.id)).notes["0"],
            ).toBe("private local account note");
            expect(store.commits).toHaveLength(2);
          }),
        );
      }),
  );

  it.effect(
    "rejects logical ID collisions before any account content is exposed or rewritten",
    () =>
      Effect.gen(function* () {
        const { account, originalRows } = yield* accountFixture;
        const row = originalRows[1];
        expect(row).toBeDefined();
        if (row === undefined) return;
        const store = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(3),
          rows: [
            ...originalRows,
            { ...row, id: row.id.toUpperCase(), rank: 1 },
          ],
        });
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            expect(
              (yield* Effect.flip(library.listAccount(account))).reason,
            ).toBe("corrupt");
            expect(
              yield* Effect.flip(
                library.openAccount(account, ACCOUNT_STORY_ID),
              ),
            ).toMatchObject({ reason: "corrupt" });
            expect(store.commits).toHaveLength(0);
            expect(Array.from(store.rows().values())).toEqual([
              ...originalRows,
              { ...row, id: row.id.toUpperCase(), rank: 1 },
            ]);
          }),
        );
      }),
  );

  it.effect(
    "counts clean, parted and unsent copies without exposing their contents",
    () =>
      Effect.gen(function* () {
        const account = LocalAccountKey.make("synthetic-account");
        const rows = yield* Effect.forEach(
          [
            { id: MINIMAL_GUEST_ID, remoteID: "clean" },
            {
              id: ACCOUNT_STORY_ID,
              remoteID: "parted",
              parted: true,
              notes: { "0": "private parted draft" },
            },
            { id: ACCOUNT_TWIN_ID, remoteID: "marked", marks: [0] },
          ],
          (wire) =>
            Effect.gen(function* () {
              const story = yield* decodeStory(
                JSON.stringify({
                  ...FIXTURE_WIRE[0],
                  ...wire,
                  accountID: account,
                }),
              );
              return yield* encodeStoredStoryRow(story, 1);
            }),
        );
        const store = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows,
        });
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            expect((yield* library.listAccount(account)).stories).toHaveLength(
              3,
            );
            expect(yield* library.unsentChanges(account)).toMatchObject({
              storyCount: 2,
              hiddenTwinCount: 0,
            });
          }),
        );
      }),
  );

  it.effect(
    "rejects queued and in-flight reads after an account switches away and back",
    () =>
      Effect.gen(function* () {
        const { account, other, store } = yield* accountFixture;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        store.setNextReadHook({ entered, release });
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            const reading = yield* library
              .openAccount(account, ACCOUNT_STORY_ID)
              .pipe(Effect.result, Effect.forkChild);
            yield* Deferred.await(entered);
            const queued = yield* library
              .listAccount(account)
              .pipe(Effect.result, Effect.forkChild);
            yield* Effect.yieldNow;
            yield* library.activate(other);
            yield* library.activate(account);
            yield* Deferred.succeed(release, undefined);
            for (const result of [
              yield* Fiber.join(reading),
              yield* Fiber.join(queued),
            ]) {
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: { reason: "stale_commit" },
              });
            }
            expect((yield* library.listAccount(account)).stories).toHaveLength(
              1,
            );
            expect(store.commits).toHaveLength(0);
          }),
        );
      }),
  );

  it.effect(
    "rechecks queued writes under the lock and refuses a stale in-flight acknowledgement",
    () =>
      Effect.gen(function* () {
        const { account, other, store } = yield* accountFixture;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            const document = yield* library.openAccount(
              account,
              ACCOUNT_STORY_ID,
            );
            store.setNextCommitHook({ entered, release });
            const save = (text: string) =>
              library.saveAccountNote(account, {
                storyId: document.id,
                paragraphIndex: 0,
                expectedGeneration: document.generation,
                expectedAccountEpoch: document.accountEpoch,
                text,
              });
            const writing = yield* save(
              "committed before switch acknowledgement",
            ).pipe(Effect.result, Effect.forkChild);
            yield* Deferred.await(entered);
            const queued = yield* save("must never be written").pipe(
              Effect.result,
              Effect.forkChild,
            );
            yield* Effect.yieldNow;
            yield* library.activate(other);
            yield* Deferred.succeed(release, undefined);
            for (const fiber of [writing, queued]) {
              const result = yield* Fiber.join(fiber);
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: { reason: "stale_commit" },
              });
            }
            expect(store.commits).toHaveLength(1);
            yield* library.activate(account);
            expect(
              (yield* library.openAccount(account, document.id)).notes["0"],
            ).toBe("committed before switch acknowledgement");
          }),
        );
      }),
  );

  it.effect(
    "requires reload after an ambiguous commit and recovers the actual durable note",
    () =>
      Effect.gen(function* () {
        const { account, store } = yield* accountFixture;
        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            const document = yield* library.openAccount(
              account,
              ACCOUNT_STORY_ID,
            );
            store.loseNextAcknowledgement();
            const input = {
              storyId: document.id,
              paragraphIndex: 0,
              expectedGeneration: document.generation,
              expectedAccountEpoch: document.accountEpoch,
              text: "durable without acknowledgement",
            };
            expect(
              yield* Effect.flip(library.saveAccountNote(account, input)),
            ).toMatchObject({ reason: "unavailable" });
            expect(
              (yield* Effect.flip(library.openAccount(account, document.id)))
                ._tag,
            ).toBe("Library.PersistenceError");
            yield* Effect.flip(library.saveAccountNote(account, input));
            expect(store.commits).toHaveLength(1);
            yield* library.reload;
            const recovered = yield* library.openAccount(account, document.id);
            expect(recovered.notes["0"]).toBe(input.text);
            expect(recovered.generation).toBe(4);
            expect(
              yield* Effect.flip(library.saveAccountNote(account, input)),
            ).toMatchObject({ reason: "stale_commit" });
          }),
        );
      }),
  );
});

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
    "preserves exact SQLite row key spelling on update and rejects case-variant duplicate rows",
    () =>
      Effect.gen(function* () {
        const lowercaseId = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
        const lowercaseStoryId = StoryId.make(lowercaseId);
        const lowercaseWire = { ...FIXTURE_WIRE[1], id: lowercaseId };
        const story = yield* decodeStory(JSON.stringify(lowercaseWire));
        const encoded = yield* encodeStoredStoryRow(story, 7);

        // Existing valid lowercase SQLite primary key updates in place without creating an uppercase duplicate.
        const lowercaseRowStore = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: [{ id: lowercaseId, rank: 7, body: encoded.body }],
        });

        yield* runWithStore(
          lowercaseRowStore,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const opened = yield* library.open(FERRY_GUEST_ID);
            expect(opened.id).toBe(lowercaseId);

            const saved = yield* library.saveNote({
              storyId: lowercaseStoryId,
              paragraphIndex: 2,
              expectedGeneration: opened.generation,
              text: "Lowercase key preserved",
            });
            expect(saved).toEqual({
              _tag: "SavedOnDevice",
              revision: 2,
              generation: 2,
            });

            yield* library.reload;
            expect((yield* library.open(FERRY_GUEST_ID)).notes["2"]).toBe(
              "Lowercase key preserved",
            );
          }),
        );

        expect(lowercaseRowStore.commits).toHaveLength(1);
        expect(lowercaseRowStore.commits[0]?.rows[0]?.id).toBe(lowercaseId);
        expect(lowercaseRowStore.commits[0]?.rows[0]?.rank).toBe(7);
        expect(Array.from(lowercaseRowStore.rows().keys())).toEqual([
          lowercaseId,
        ]);
        const persistedLower = yield* decodeStory(
          lowercaseRowStore.rows().get(lowercaseId)?.body ?? new Uint8Array(),
        );
        expect(persistedLower.id).toBe(lowercaseId);
        expect(persistedLower.notes["2"]).toBe("Lowercase key preserved");

        // Canonical uppercase SQLite key with lowercase JSON story.id preserves the uppercase SQLite key.
        const uppercaseKeyStore = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: [encoded],
        });

        yield* runWithStore(
          uppercaseKeyStore,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const opened = yield* library.open(lowercaseStoryId);
            yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 2,
              expectedGeneration: opened.generation,
              text: "Uppercase key preserved",
            });
          }),
        );

        expect(Array.from(uppercaseKeyStore.rows().keys())).toEqual([
          lowercaseId.toUpperCase(),
        ]);

        // Case-variant rows duplicating the same logical story ID fail closed as corrupt.
        const collidingStore = makeInMemoryLibraryStore({
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(1),
          rows: [
            { id: lowercaseId, rank: 7, body: encoded.body },
            { id: lowercaseId.toUpperCase(), rank: 6, body: encoded.body },
          ],
        });

        yield* runWithStore(
          collidingStore,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            const expectedCorrupt = new LibraryPersistenceError({
              reason: "corrupt",
            });
            expect(yield* Effect.flip(library.list)).toEqual(expectedCorrupt);
            expect(yield* Effect.flip(library.open(FERRY_GUEST_ID))).toEqual(
              expectedCorrupt,
            );
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: lowercaseStoryId,
                  paragraphIndex: 0,
                  expectedGeneration: StoryGeneration.make(1),
                  text: "Blocked on duplicate case variants",
                }),
              ),
            ).toEqual(expectedCorrupt);
          }),
        );
        expect(collidingStore.commits).toHaveLength(0);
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

            // Non-advancing commit revision fails closed until reload so memory cannot diverge from disk.
            store.setCommitRevisionOverride(4);
            const expectedCorrupt = new LibraryPersistenceError({
              reason: "corrupt",
            });
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: retried.generation,
                  text: "Committed before bad revision reply",
                }),
              ),
            ).toEqual(expectedCorrupt);
            expect(yield* Effect.flip(library.open(FERRY_GUEST_ID))).toEqual(
              expectedCorrupt,
            );
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: retried.generation,
                  text: "Blocked while diverged",
                }),
              ),
            ).toEqual(expectedCorrupt);
            store.setCommitRevisionOverride(undefined);

            // Reload recovers from the fail-closed state and reflects the persisted row.
            yield* library.reload;
            const recovered = yield* library.open(FERRY_GUEST_ID);
            expect(recovered.notes["0"]).toBe(
              "Committed before bad revision reply",
            );

            // External store revision bump surfaces stale_commit until reload.
            store.bumpRevisionExternally();
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 0,
                  expectedGeneration: recovered.generation,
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
                  expectedGeneration: recovered.generation,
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
                expectedIndex: 0,
              },
              {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: ferry.paragraphs.length,
                expectedGeneration: ferry.generation,
                expectedIndex: ferry.paragraphs.length,
              },
              {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: -1,
                expectedGeneration: ferry.generation,
                expectedIndex: -1,
              },
              {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: Number.NaN,
                expectedGeneration: ferry.generation,
                expectedIndex: -1,
              },
            ]) {
              expect(
                yield* Effect.flip(
                  library.saveNote({
                    storyId: attempt.storyId,
                    paragraphIndex: attempt.paragraphIndex,
                    expectedGeneration: attempt.expectedGeneration,
                    text: "Invalid anchor",
                  }),
                ),
              ).toEqual(
                new LibraryInvalidAnchor({
                  storyId: attempt.storyId,
                  paragraphIndex: attempt.expectedIndex,
                }),
              );
            }

            // Stale expectedGeneration takes precedence over out-of-bounds paragraph index.
            expect(
              yield* Effect.flip(
                library.saveNote({
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: ferry.paragraphs.length + 5,
                  expectedGeneration: StoryGeneration.make(0),
                  text: "Stale editor after paragraph shrink",
                }),
              ),
            ).toEqual(new LibraryPersistenceError({ reason: "stale_commit" }));
          }),
        );

        expect(store.commits).toHaveLength(0);
      }),
  );

  it.effect(
    "keeps state and locks coherent when read, queued save, or in-flight commit fibers are interrupted",
    () =>
      Effect.gen(function* () {
        const store = yield* seedFixtureSqliteStore;

        yield* runWithStore(
          store,
          Effect.gen(function* () {
            const library = yield* ReadingLibrary;

            // Interrupting initial read leaves store unloaded (not Failed) and releases writeLock.
            const readEntered = yield* Deferred.make<void>();
            const readRelease = yield* Deferred.make<void>();
            store.setNextReadHook({
              entered: readEntered,
              release: readRelease,
            });
            const interruptedLoad = yield* Effect.forkChild(library.list);
            yield* Deferred.await(readEntered);
            yield* Fiber.interrupt(interruptedLoad);

            const loaded = yield* library.open(FERRY_GUEST_ID);
            expect(loaded.generation).toBe(3);

            // Interrupting an in-flight commit still finishes its uninterruptible state update,
            // while a queued writer interrupted on the semaphore never commits.
            const commitEntered = yield* Deferred.make<void>();
            const commitRelease = yield* Deferred.make<void>();
            store.setNextCommitHook({
              entered: commitEntered,
              release: commitRelease,
            });

            const inFlight = yield* Effect.forkChild(
              library.saveNote({
                storyId: FERRY_GUEST_ID,
                paragraphIndex: 0,
                expectedGeneration: loaded.generation,
                text: "Committed through interruption",
              }),
            );
            yield* Deferred.await(commitEntered);

            const queued = yield* Effect.forkChild(
              library.saveNote({
                storyId: FERRY_GUEST_ID,
                paragraphIndex: 1,
                expectedGeneration: loaded.generation,
                text: "Cancelled while queued",
              }),
            );
            yield* Effect.yieldNow;
            yield* Fiber.interrupt(queued);

            const interruptInFlight = yield* Effect.forkChild(
              Fiber.interrupt(inFlight),
            );
            yield* Deferred.succeed(commitRelease, undefined);
            yield* Fiber.join(interruptInFlight);

            expect(store.commits).toHaveLength(1);
            const afterInterrupt = yield* library.open(FERRY_GUEST_ID);
            expect(afterInterrupt.generation).toBe(4);
            expect(afterInterrupt.notes["0"]).toBe(
              "Committed through interruption",
            );

            // Lock was released cleanly so subsequent saves succeed.
            const followUp = yield* library.saveNote({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              expectedGeneration: afterInterrupt.generation,
              text: "Follow-up after interruption",
            });
            expect(followUp).toEqual({
              _tag: "SavedOnDevice",
              revision: 5,
              generation: 5,
            });
          }),
        );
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
