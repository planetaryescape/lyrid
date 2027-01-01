import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema, Struct } from "effect";
import { UiSchema } from "effect/ui";
import { Play, TestHost } from "effect/ui/testing";
import {
  type GuestStoryDocument,
  StoryGeneration,
} from "../src/library/LibraryModels";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  type LibraryStoreSnapshot,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import { ReadingLibraryLive } from "../src/library/ReadingLibrary";
import {
  documentSourceLabel,
  GuestReaderCommandsLive,
  GuestReaderLoadResult,
  guestReaderLoadResultFields,
  groupParagraphRows,
  LoadGuestDocument,
  marksByParagraph,
} from "../src/reader/GuestReaderCommand";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";
import {
  NonNegativeInt,
  StoryId,
  SwiftUrl,
  SwiftUuid,
} from "../src/story/SwiftPrimitives";

const FIXTURE_BYTES = new Uint8Array(
  readFileSync(
    resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
  ),
);

const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const UNKNOWN_STORY_ID = StoryId.make("FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF");

const RunnerMessage = UiSchema.TaggedEnum({
  Load: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
    reload: Schema.Boolean,
  },
  ...guestReaderLoadResultFields,
});

const CommandRunner = Native.component({
  name: "GuestReaderCommandRunner",
  model: Schema.NullOr(GuestReaderLoadResult),
  message: RunnerMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    Load: ($, { attemptId, storyId, reload }) =>
      $.run(LoadGuestDocument.make({ attemptId, storyId, reload })),
    DocumentLoaded: ($, { attemptId, storyId, document }) =>
      $.set(
        GuestReaderLoadResult.DocumentLoaded({ attemptId, storyId, document }),
      ),
    DocumentMissing: ($, { attemptId, storyId }) =>
      $.set(GuestReaderLoadResult.DocumentMissing({ attemptId, storyId })),
    DocumentLoadFailed: ($, { attemptId, storyId, reason }) =>
      $.set(
        GuestReaderLoadResult.DocumentLoadFailed({
          attemptId,
          storyId,
          reason,
        }),
      ),
  },
  view: (h) => h.view.prop("testID", "runner"),
});

function makeFixtureStore() {
  return Effect.gen(function* () {
    const stories = yield* decodeLibrarySnapshot({
      _tag: "legacyJson",
      userVersion: 0,
      payload: FIXTURE_BYTES,
    });
    const encodedRows = yield* Effect.forEach(stories, (story, index) =>
      encodeStoredStoryRow(story, stories.length - index),
    );
    let currentRevision = StoreRevision.make(1);
    let userVersion = 1;
    let readFailure: LibraryPersistenceFailureReason | undefined;
    const rows: ReadonlyArray<PersistedStoryRow> = encodedRows.map((row) => ({
      id: row.id,
      rank: row.rank,
      body: new Uint8Array(row.body),
    }));

    const read = Effect.fnUntraced(function* () {
      if (readFailure !== undefined) {
        return yield* new LibraryPersistenceError({ reason: readFailure });
      }
      return {
        _tag: "sqlite" as const,
        userVersion,
        revision: currentRevision,
        rows: rows.map((row) => ({
          id: row.id,
          rank: row.rank,
          body: new Uint8Array(row.body),
        })),
      } satisfies LibraryStoreSnapshot;
    });

    const persistenceLayer = Layer.succeed(LibraryPersistence, {
      read: read(),
      commit: () =>
        Effect.fail(new LibraryPersistenceError({ reason: "unavailable" })),
    });
    const libraryLayer = ReadingLibraryLive.pipe(
      Layer.provide(persistenceLayer),
    );
    const layer = Layer.mergeAll(
      TestHost.layer(),
      TestDevice.layer("ios"),
      libraryLayer,
      GuestReaderCommandsLive.pipe(Layer.provide(libraryLayer)),
    );

    return {
      layer,
      setUserVersion: (next: number) => {
        userVersion = next;
      },
      setReadFailure: (next: LibraryPersistenceFailureReason | undefined) => {
        readFailure = next;
      },
      bumpRevision: () => {
        currentRevision = StoreRevision.make(currentRevision + 1, {
          disableChecks: true,
        });
      },
    };
  });
}

describe("GuestReaderCommand", () => {
  it.effect(
    "loads guest story document case-insensitively and blocks account-scoped or unknown stories",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureStore();

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});

          play.root.send(
            RunnerMessage.Load({
              attemptId: 1,
              storyId: StoryId.make(FERRY_GUEST_ID.toLowerCase()),
              reload: false,
            }),
          );
          yield* TestHost.settle;

          const loaded = play.root.model();
          expect(loaded?._tag).toBe("DocumentLoaded");
          if (loaded?._tag === "DocumentLoaded") {
            expect(loaded.attemptId).toBe(1);
            expect(loaded.storyId).toBe(FERRY_GUEST_ID);
            const doc = Redacted.value(loaded.document);
            expect(doc.title).toBe("The Ferry at Dawn");
            expect(doc.paragraphs).toHaveLength(7);
            expect(doc.notes["1"]).toBe(
              "Second lowercase tea after astral clef",
            );
            expect(doc.marks.has(0)).toBe(true);
            expect(doc.marks.has(1)).toBe(true);
            expect(doc.ink?.size).toBe(3);
          }

          // Account-owned story stays hidden from guest reader.
          play.root.send(
            RunnerMessage.Load({
              attemptId: 2,
              storyId: ACCOUNT_STORY_ID,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual(
            GuestReaderLoadResult.DocumentMissing({
              attemptId: 2,
              storyId: ACCOUNT_STORY_ID,
            }),
          );

          // Unknown ID also returns DocumentMissing.
          play.root.send(
            RunnerMessage.Load({
              attemptId: 3,
              storyId: UNKNOWN_STORY_ID,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual(
            GuestReaderLoadResult.DocumentMissing({
              attemptId: 3,
              storyId: UNKNOWN_STORY_ID,
            }),
          );
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "surfaces persistence failure reasons and recovers when reload succeeds",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureStore();
        harness.setUserVersion(99);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});

          play.root.send(
            RunnerMessage.Load({
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual(
            GuestReaderLoadResult.DocumentLoadFailed({
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              reason: "unsupported_revision",
            }),
          );

          harness.setUserVersion(1);
          harness.setReadFailure("disk_full");
          play.root.send(
            RunnerMessage.Load({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              reload: true,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual(
            GuestReaderLoadResult.DocumentLoadFailed({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              reason: "disk_full",
            }),
          );

          harness.setReadFailure(undefined);
          harness.bumpRevision();
          play.root.send(
            RunnerMessage.Load({
              attemptId: 3,
              storyId: FERRY_GUEST_ID,
              reload: true,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("DocumentLoaded");
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it("groups consecutive table cells by row and indexes multi-paragraph ink marks", () => {
    expect(groupParagraphRows(undefined, 0)).toEqual([]);
    expect(groupParagraphRows(undefined, 3)).toEqual([[0], [1], [2]]);
    expect(
      groupParagraphRows(
        {
          "0": {
            block: { _tag: "heading", level: 2 },
            spans: [],
            before: [],
            after: [],
          },
          "1": {
            block: { _tag: "cell", row: 1, column: 0, header: true },
            spans: [],
            before: [],
            after: [],
          },
          "2": {
            block: { _tag: "cell", row: 1, column: 1, header: true },
            spans: [],
            before: [],
            after: [],
          },
          "3": {
            block: { _tag: "cell", row: 2, column: 0, header: false },
            spans: [],
            before: [],
            after: [],
          },
          "4": {
            block: { _tag: "cell", row: 2, column: 1, header: false },
            spans: [],
            before: [],
            after: [],
          },
          "5": {
            block: { _tag: "body" },
            spans: [],
            before: [],
            after: [],
          },
        },
        6,
      ),
    ).toEqual([[0], [1, 2], [3, 4], [5]]);

    const ink = new Map([
      [
        SwiftUuid.make("11111111-1111-4111-8111-111111111111"),
        {
          id: SwiftUuid.make("11111111-1111-4111-8111-111111111111"),
          paragraph: 1,
          text: "tea",
          offset: 11,
          kind: "underline",
          color: "graphite",
          imported: false,
        },
      ],
      [
        SwiftUuid.make("22222222-2222-4222-8222-222222222222"),
        {
          id: SwiftUuid.make("22222222-2222-4222-8222-222222222222"),
          paragraph: 0,
          text: "clear 👋 water\n𝄞 Tea",
          offset: 9,
          kind: "highlight",
          color: "green",
          imported: true,
          pieces: [
            { paragraph: 0, offset: 9, length: 14 },
            { paragraph: 1, offset: 0, length: 6 },
          ],
        },
      ],
    ]);

    const grouped = marksByParagraph(ink);
    expect(grouped.get(0)?.map((m) => m.id)).toEqual([
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(grouped.get(1)?.map((m) => m.id)).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(grouped.get(2)).toBeUndefined();

    const baseDoc: GuestStoryDocument = {
      id: FERRY_GUEST_ID,
      rank: 1,
      generation: StoryGeneration.make(1),
      title: "Title",
      paragraphs: [],
      notes: {},
      marks: new Set(),
      position: 0,
      audioPosition: 0,
      finished: false,
      favorite: false,
      summary: "",
    };
    expect(documentSourceLabel(Struct.assign(baseDoc, { author: "Ada" }))).toBe(
      "Ada",
    );
    expect(
      documentSourceLabel(
        Struct.assign(baseDoc, {
          author: "  ",
          url: SwiftUrl.make("https://www.example.com/essays/1"),
        }),
      ),
    ).toBe("example.com");
    expect(documentSourceLabel(baseDoc)).toBe("On my device");
  });
});
