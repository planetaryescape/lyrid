import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Play, TestHost } from "effect/ui/testing";
import {
  type GuestStorySummary,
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
  GuestLibraryCommandsLive,
  guestLibraryFailureText,
  GuestLibraryLoadResult,
  guestLibraryLoadResultFields,
  GuestStoryOpenResult,
  guestStoryOpenResultFields,
  LoadGuestLibrary,
  OpenGuestStory,
  sameStoryId,
  storyAccessibilityLabel,
  storyProgressValue,
  storySourceLabel,
  visibleGuestStories,
} from "../src/reader/GuestLibraryCommand";
import { decodeStory, encodeStoredStoryRow } from "../src/story/StoryCodec";
import { NonNegativeInt, StoryId } from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const FIXTURE_WIRE = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(readFileSync(SWIFT_FIXTURE_PATH, "utf8")));

const MINIMAL_GUEST_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const ACCOUNT_TWIN_ID = StoryId.make("C2345678-9ABC-4DEF-8012-3456789ABCDE");
const FINISHED_GUEST_ID = StoryId.make("D3456789-ABCD-4EF0-8123-456789ABCDEF");
const UNKNOWN_STORY_ID = StoryId.make("FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF");

const RunnerMessage = UiSchema.TaggedEnum({
  Load: { attemptId: NonNegativeInt, reload: Schema.Boolean },
  Open: { attemptId: NonNegativeInt, storyId: StoryId },
  ...guestLibraryLoadResultFields,
  ...guestStoryOpenResultFields,
});

const CommandRunner = Native.component({
  name: "GuestLibraryCommandRunner",
  model: Schema.Struct({
    lastLoad: Schema.NullOr(GuestLibraryLoadResult),
    lastOpen: Schema.NullOr(GuestStoryOpenResult),
  }),
  message: RunnerMessage,
  restore: false,
}).make({
  init: () => ({ lastLoad: null, lastOpen: null }),
  update: {
    Load: ($, { attemptId, reload }) =>
      $.run(LoadGuestLibrary.make({ attemptId, reload })),
    Open: ($, { attemptId, storyId }) =>
      $.run(OpenGuestStory.make({ attemptId, storyId })),
    Loaded: ($, { attemptId, revision, stories }) =>
      $.evolve({
        lastLoad: GuestLibraryLoadResult.Loaded({
          attemptId,
          revision,
          stories,
        }),
      }),
    LoadFailed: ($, { attemptId, reason }) =>
      $.evolve({
        lastLoad: GuestLibraryLoadResult.LoadFailed({ attemptId, reason }),
      }),
    StoryOpened: ($, { attemptId, storyId }) =>
      $.evolve({
        lastOpen: GuestStoryOpenResult.StoryOpened({ attemptId, storyId }),
      }),
    StoryMissing: ($, { attemptId, storyId }) =>
      $.evolve({
        lastOpen: GuestStoryOpenResult.StoryMissing({ attemptId, storyId }),
      }),
    OpenFailed: ($, { attemptId, storyId, reason }) =>
      $.evolve({
        lastOpen: GuestStoryOpenResult.OpenFailed({
          attemptId,
          storyId,
          reason,
        }),
      }),
  },
  view: (h) => h.view.prop("testID", "runner"),
});

function makeStoreLayer(
  read: () => Effect.Effect<LibraryStoreSnapshot, LibraryPersistenceError>,
) {
  const readStore = Effect.fnUntraced(function* () {
    return yield* read();
  });
  const commitStore = Effect.fnUntraced(function* () {
    return yield* new LibraryPersistenceError({ reason: "unavailable" });
  });
  const persistenceLayer = Layer.succeed(LibraryPersistence, {
    read: readStore(),
    commit: commitStore,
  });
  return Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    GuestLibraryCommandsLive.pipe(
      Layer.provide(ReadingLibraryLive),
      Layer.provide(persistenceLayer),
    ),
  );
}

const seedFixtureRows = Effect.gen(function* () {
  const [minimalWire, ferryWire, accountWire] = FIXTURE_WIRE;
  const minimal = yield* decodeStory(JSON.stringify(minimalWire));
  const ferry = yield* decodeStory(JSON.stringify(ferryWire));
  const account = yield* decodeStory(JSON.stringify(accountWire));
  const twin = yield* decodeStory(
    JSON.stringify({ ...accountWire, id: ACCOUNT_TWIN_ID }),
  );
  return yield* Effect.all([
    encodeStoredStoryRow(minimal, 10),
    encodeStoredStoryRow(twin, 25),
    encodeStoredStoryRow(account, 35),
    encodeStoredStoryRow(ferry, 40),
  ]);
});

const summary = (
  overrides: Partial<GuestStorySummary> & {
    readonly id: StoryId;
    readonly rank: number;
    readonly title: string;
  },
): GuestStorySummary => ({
  generation: StoryGeneration.make(1),
  paragraphCount: 6,
  noteCount: 0,
  position: 0,
  finished: false,
  favorite: false,
  summary: "",
  ...overrides,
});

describe("GuestLibraryCommand", () => {
  it.effect(
    "loads guest-only summaries in rank DESC order with redacted payloads and enforces account isolation on open",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const snapshot: LibraryStoreSnapshot = {
          _tag: "sqlite",
          userVersion: 1,
          revision: StoreRevision.make(3),
          rows,
        };

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          play.root.send(RunnerMessage.Load({ attemptId: 1, reload: false }));
          yield* TestHost.settle;

          const load = play.root.model()?.lastLoad;
          expect(load?._tag).toBe("Loaded");
          if (load === null || load === undefined || load._tag !== "Loaded") {
            return;
          }

          expect(load.attemptId).toBe(1);
          expect(load.revision).toBe(3);
          const stories = Redacted.value(load.stories);
          expect(stories.map((story) => [story.id, story.rank])).toEqual([
            [FERRY_GUEST_ID, 40],
            [MINIMAL_GUEST_ID, 10],
          ]);

          play.root.send(
            RunnerMessage.Open({ attemptId: 1, storyId: FERRY_GUEST_ID }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.lastOpen).toEqual({
            _tag: "StoryOpened",
            attemptId: 1,
            storyId: FERRY_GUEST_ID,
          });

          // Hidden account copies, twins, and unknown IDs all fail as StoryMissing.
          let openAttempt = 2;
          for (const blockedId of [
            ACCOUNT_STORY_ID,
            ACCOUNT_TWIN_ID,
            UNKNOWN_STORY_ID,
          ]) {
            play.root.send(
              RunnerMessage.Open({
                attemptId: openAttempt,
                storyId: blockedId,
              }),
            );
            yield* TestHost.settle;
            expect(play.root.model()?.lastOpen).toEqual({
              _tag: "StoryMissing",
              attemptId: openAttempt,
              storyId: blockedId,
            });
            openAttempt += 1;
          }

          const serialized = JSON.stringify(play.root.log());
          expect(serialized).not.toContain("The Ferry at Dawn");
          expect(serialized).not.toContain("Synthetic Fixture Author");
          expect(serialized).not.toContain("Hidden Account Twin Candidate");
        }).pipe(Effect.provide(makeStoreLayer(() => Effect.succeed(snapshot))));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "surfaces every persistence failure reason without leaking private bytes and recovers on reload",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const secret = "private-corrupt-sentinel-7731";
        const reasons: ReadonlyArray<LibraryPersistenceFailureReason> = [
          "unavailable",
          "disk_full",
          "corrupt",
          "unsupported_revision",
          "stale_commit",
        ];

        for (const reason of reasons) {
          let fail = true;
          yield* Effect.gen(function* () {
            const play = yield* Play.make(CommandRunner, {});
            play.root.send(RunnerMessage.Load({ attemptId: 1, reload: false }));
            yield* TestHost.settle;
            expect(play.root.model()?.lastLoad).toEqual({
              _tag: "LoadFailed",
              attemptId: 1,
              reason,
            });
            expect(guestLibraryFailureText[reason].length).toBeGreaterThan(0);
            expect(guestLibraryFailureText[reason]).not.toContain(secret);

            play.root.send(
              RunnerMessage.Open({ attemptId: 1, storyId: FERRY_GUEST_ID }),
            );
            yield* TestHost.settle;
            expect(play.root.model()?.lastOpen).toEqual({
              _tag: "OpenFailed",
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              reason,
            });

            fail = false;
            // Cached list stays failed until explicit reload recovers.
            play.root.send(RunnerMessage.Load({ attemptId: 2, reload: false }));
            yield* TestHost.settle;
            expect(play.root.model()?.lastLoad).toEqual({
              _tag: "LoadFailed",
              attemptId: 2,
              reason,
            });

            play.root.send(RunnerMessage.Load({ attemptId: 3, reload: true }));
            yield* TestHost.settle;
            const recovered = play.root.model()?.lastLoad;
            expect(recovered?._tag).toBe("Loaded");
            if (
              recovered !== null &&
              recovered !== undefined &&
              recovered._tag === "Loaded"
            ) {
              expect(recovered.attemptId).toBe(3);
              expect(
                Redacted.value(recovered.stories).map((story) => story.id),
              ).toEqual([FERRY_GUEST_ID, MINIMAL_GUEST_ID]);
            }
          }).pipe(
            Effect.provide(
              makeStoreLayer(() =>
                fail
                  ? Effect.fail(new LibraryPersistenceError({ reason }))
                  : Effect.succeed({
                      _tag: "sqlite",
                      userVersion: 1,
                      revision: StoreRevision.make(4),
                      rows,
                    }),
              ),
            ),
            Effect.scoped,
          );
        }

        // Corrupt SQLite bytes decode through ReadingLibrary as corrupt without leaking text.
        const corruptRow: PersistedStoryRow = {
          id: MINIMAL_GUEST_ID,
          rank: 1,
          body: new TextEncoder().encode(`{"title":"${secret}"`),
        };
        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          play.root.send(RunnerMessage.Load({ attemptId: 1, reload: false }));
          yield* TestHost.settle;
          expect(play.root.model()?.lastLoad).toEqual({
            _tag: "LoadFailed",
            attemptId: 1,
            reason: "corrupt",
          });
          expect(JSON.stringify(play.root.log())).not.toContain(secret);
        }).pipe(
          Effect.provide(
            makeStoreLayer(() =>
              Effect.succeed({
                _tag: "sqlite",
                userVersion: 1,
                revision: StoreRevision.make(0),
                rows: [corruptRow],
              }),
            ),
          ),
          Effect.scoped,
        );
      }),
  );

  it("filters guest shelves, promotes case-insensitive lastRead only on Up next, and computes Swift-matching row metadata", () => {
    const stories: ReadonlyArray<GuestStorySummary> = [
      summary({
        id: FERRY_GUEST_ID,
        rank: 40,
        title: "The Ferry at Dawn",
        author: "  Synthetic Author  ",
        favorite: true,
        position: 1,
        paragraphCount: 7,
        noteCount: 2,
      }),
      summary({
        id: FINISHED_GUEST_ID,
        rank: 30,
        title: "Completed Essay",
        url: "https://www.example.test/essays/done",
        finished: true,
        favorite: true,
        position: 5,
        paragraphCount: 6,
      }),
      summary({
        id: MINIMAL_GUEST_ID,
        rank: 10,
        title: "   ",
        author: "   ",
        paragraphCount: 0,
        position: 0,
        noteCount: 1,
      }),
    ];

    const lowercaseMinimal = StoryId.make(MINIMAL_GUEST_ID.toLowerCase());
    expect(sameStoryId(MINIMAL_GUEST_ID, lowercaseMinimal)).toBe(true);
    expect(sameStoryId(MINIMAL_GUEST_ID, FERRY_GUEST_ID)).toBe(false);

    // Up next excludes finished stories and promotes lastRead case-insensitively.
    expect(
      visibleGuestStories(stories, "unread", lowercaseMinimal).map(
        (story) => story.id,
      ),
    ).toEqual([MINIMAL_GUEST_ID, FERRY_GUEST_ID]);

    // Finished story is never promoted onto Up next.
    expect(
      visibleGuestStories(stories, "unread", FINISHED_GUEST_ID).map(
        (story) => story.id,
      ),
    ).toEqual([FERRY_GUEST_ID, MINIMAL_GUEST_ID]);

    // Loved and Finished preserve rank DESC without resume promotion.
    expect(
      visibleGuestStories(stories, "loved", lowercaseMinimal).map(
        (story) => story.id,
      ),
    ).toEqual([FERRY_GUEST_ID, FINISHED_GUEST_ID]);
    expect(
      visibleGuestStories(stories, "finished", lowercaseMinimal).map(
        (story) => story.id,
      ),
    ).toEqual([FINISHED_GUEST_ID]);

    const [ferry, finished, minimal] = stories;
    if (
      ferry === undefined ||
      finished === undefined ||
      minimal === undefined
    ) {
      throw new Error("Expected three fixture summaries");
    }

    // Matches Swift Story.source: returns original non-blank author untrimmed, falls back on whitespace-only.
    expect(storySourceLabel(ferry)).toBe("  Synthetic Author  ");
    expect(storySourceLabel(finished)).toBe("example.test");
    expect(storySourceLabel(minimal)).toBe("On my device");
    expect(
      storySourceLabel(
        summary({
          id: UNKNOWN_STORY_ID,
          rank: 1,
          title: "Relative",
          url: "/relative/path",
        }),
      ),
    ).toBe("On my device");

    expect(storyProgressValue(ferry)).toBeCloseTo(2 / 7);
    expect(storyProgressValue(minimal)).toBeUndefined();
    expect(
      storyProgressValue(
        summary({
          id: UNKNOWN_STORY_ID,
          rank: 1,
          title: "Clamped",
          position: 9,
          paragraphCount: 4,
        }),
      ),
    ).toBe(1);

    expect(storyAccessibilityLabel(ferry, true)).toBe(
      "The Ferry at Dawn, Continue reading, Loved, 2 notes, 29% read, Available offline",
    );
    expect(storyAccessibilityLabel(finished, false)).toBe(
      "Completed Essay, example.test, Loved, Finished, 100% read, Available offline",
    );
    expect(storyAccessibilityLabel(minimal, false)).toBe(
      "Untitled, On my device, 1 note, Available offline",
    );
  });
});
