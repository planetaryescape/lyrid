import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Metric, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { UiSchema } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { StoryGeneration } from "../src/library/LibraryModels";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import {
  LoadMarginNote,
  LoadMarginNoteResult,
  loadMarginNoteResultFields,
  type MarginNoteFailureReason,
  marginNoteFailureText,
  marginNoteLoadFailureText,
  SaveMarginNote,
  SaveMarginNoteResult,
  saveMarginNoteResultFields,
} from "../src/reader/MarginNoteCommand";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";
import { NonNegativeInt, StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";

const FIXTURE_BYTES = new Uint8Array(
  readFileSync(
    resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
  ),
);

const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const UNKNOWN_STORY_ID = StoryId.make("FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF");

function makeSqliteFixtureStore() {
  return Effect.gen(function* () {
    const stories = yield* decodeLibrarySnapshot({
      _tag: "legacyJson",
      userVersion: 0,
      payload: FIXTURE_BYTES,
    });
    const encodedRows = yield* Effect.forEach(stories, (story, index) =>
      encodeStoredStoryRow(story, stories.length - index),
    );
    const rows = new Map<string, PersistedStoryRow>();
    for (const row of encodedRows) {
      rows.set(row.id, {
        id: row.id,
        rank: row.rank,
        body: new Uint8Array(row.body),
      });
    }

    let currentRevision = StoreRevision.make(1);
    let readCount = 0;
    let readFailure: LibraryPersistenceFailureReason | undefined;
    let commitFailure: LibraryPersistenceFailureReason | undefined;

    const read = Effect.fnUntraced(function* () {
      readCount += 1;
      if (readFailure !== undefined) {
        return yield* new LibraryPersistenceError({ reason: readFailure });
      }
      return {
        _tag: "sqlite" as const,
        userVersion: 1,
        revision: currentRevision,
        rows: Array.from(rows.values(), (row) => ({
          id: row.id,
          rank: row.rank,
          body: new Uint8Array(row.body),
        })),
      };
    });

    const commit = Effect.fnUntraced(function* (request: {
      readonly expectedRevision: StoreRevision;
      readonly rows: ReadonlyArray<PersistedStoryRow>;
    }) {
      if (commitFailure !== undefined) {
        return yield* new LibraryPersistenceError({ reason: commitFailure });
      }
      if (request.expectedRevision !== currentRevision) {
        return yield* new LibraryPersistenceError({ reason: "stale_commit" });
      }
      for (const row of request.rows) {
        rows.set(row.id, {
          id: row.id,
          rank: row.rank,
          body: new Uint8Array(row.body),
        });
      }
      currentRevision = StoreRevision.make(currentRevision + 1);
      return { revision: currentRevision };
    });

    const persistenceLayer = Layer.succeed(LibraryPersistence, {
      read: read(),
      commit,
    });

    const libraryLayer = ReadingLibraryLive.pipe(
      Layer.provide(persistenceLayer),
    );
    const commandLayer = Layer.mergeAll(
      TestHost.layer(),
      TestDevice.layer("ios"),
      libraryLayer,
      LoadMarginNote.layer.pipe(Layer.provide(libraryLayer)),
      SaveMarginNote.layer.pipe(Layer.provide(libraryLayer)),
    );

    return {
      commandLayer,
      readCount: () => readCount,
      rows: () => rows,
      setReadFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
        readFailure = reason;
      },
      setCommitFailure: (
        reason: LibraryPersistenceFailureReason | undefined,
      ) => {
        commitFailure = reason;
      },
    };
  });
}

const LoadRunnerMessage = UiSchema.TaggedEnum({
  Run: {
    loadAttemptId: NonNegativeInt,
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    reload: Schema.Boolean,
  },
  ...loadMarginNoteResultFields,
});

const LoadRunner = Native.component({
  name: "LoadMarginNoteRunner",
  model: Schema.NullOr(LoadMarginNoteResult),
  message: LoadRunnerMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    Run: ($, args) => $.run(LoadMarginNote.make(args)),
    Loaded: ($, payload) => $.set(LoadMarginNoteResult.Loaded(payload)),
    LoadFailed: ($, payload) => $.set(LoadMarginNoteResult.LoadFailed(payload)),
  },
  view: (h) => h.view.prop("testID", "load-runner"),
});

const SaveRunnerMessage = UiSchema.TaggedEnum({
  Run: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    expectedGeneration: StoryGeneration,
    text: Schema.Redacted(Schema.String),
  },
  ...saveMarginNoteResultFields,
});

const SaveRunner = Native.component({
  name: "SaveMarginNoteRunner",
  model: Schema.NullOr(SaveMarginNoteResult),
  message: SaveRunnerMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    Run: ($, args) => $.run(SaveMarginNote.make(args)),
    SaveSucceeded: ($, payload) =>
      $.set(SaveMarginNoteResult.SaveSucceeded(payload)),
    SaveFailed: ($, payload) => $.set(SaveMarginNoteResult.SaveFailed(payload)),
  },
  view: (h) => h.view.prop("testID", "save-runner"),
});

const OtlpTraceId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
const OtlpSpanId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/));

const OtlpSpanRecord = Schema.Struct({
  traceId: OtlpTraceId,
  spanId: OtlpSpanId,
  parentSpanId: Schema.optionalKey(OtlpSpanId),
  name: Schema.String,
  attributes: Schema.Array(Schema.Unknown),
  events: Schema.Array(Schema.Unknown),
});

const decodeOtlpTraces = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      resourceSpans: Schema.Array(
        Schema.Struct({
          scopeSpans: Schema.Array(
            Schema.Struct({
              spans: Schema.Array(OtlpSpanRecord),
            }),
          ),
        }),
      ),
    }),
  ),
);

function captureOtlp<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.gen(function* () {
    const deliveries: Array<{ readonly url: string; readonly body: string }> =
      [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag === "Uint8Array") {
          deliveries.push({
            url: request.url,
            body: new TextDecoder().decode(request.body.body),
          });
        }
        return HttpClientResponse.fromWeb(request, new Response("{}"));
      }),
    );
    yield* effect.pipe(
      Effect.andThen(Effect.flatMap(OtlpExporter.Flusher, (f) => f.flush)),
      Effect.provide(
        localTelemetry.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        ),
      ),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    );
    return deliveries;
  });
}

describe("MarginNoteCommand", () => {
  it.effect(
    "loads guest paragraph notes, saves and clears durably, preserves untouched rows, and redacts logs",
    () =>
      Effect.gen(function* () {
        const store = yield* makeSqliteFixtureStore();
        const accountRowBefore = new Uint8Array(
          store.rows().get(ACCOUNT_STORY_ID)?.body ?? [],
        );
        const privateNote = "Private synthetic note text 918273";

        yield* Effect.gen(function* () {
          const loadPlay = yield* Play.make(LoadRunner, {});
          const savePlay = yield* Play.make(SaveRunner, {});
          yield* loadPlay.expect(Locator.testId("load-runner")).toExist();
          yield* savePlay.expect(Locator.testId("save-runner")).toExist();

          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: false,
            }),
          );
          yield* TestHost.settle;

          const opened = loadPlay.root.model();
          expect(opened?._tag).toBe("Loaded");
          if (opened?._tag !== "Loaded") return;
          expect(opened.storyId).toBe(FERRY_GUEST_ID);
          expect(Redacted.value(opened.passage)).toBe("𝄞 Tea tea tea");
          expect(Redacted.value(opened.note)).toBe(
            "Second lowercase tea after astral clef",
          );

          // Save updated margin note durably.
          savePlay.root.send(
            SaveRunnerMessage.Run({
              attemptId: 1,
              storyId: opened.storyId,
              paragraphIndex: 1,
              expectedGeneration: opened.generation,
              text: Redacted.make(privateNote),
            }),
          );
          yield* TestHost.settle;

          const saved = savePlay.root.model();
          expect(saved?._tag).toBe("SaveSucceeded");
          if (saved?._tag !== "SaveSucceeded") return;
          expect(saved.attemptId).toBe(1);
          expect(saved.revision).toBe(StoreRevision.make(2));
          expect(saved.generation).toBe(StoryGeneration.make(2));

          // Reload from persisted rows and verify the saved text survived.
          const readsBeforeReopen = store.readCount();
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: true,
            }),
          );
          yield* TestHost.settle;
          expect(store.readCount()).toBe(readsBeforeReopen + 1);
          const reopened = loadPlay.root.model();
          expect(reopened?._tag).toBe("Loaded");
          if (reopened?._tag !== "Loaded") return;
          expect(Redacted.value(reopened.note)).toBe(privateNote);
          expect(reopened.generation).toBe(saved.generation);

          // Clearing a note removes it durably in persisted rows.
          savePlay.root.send(
            SaveRunnerMessage.Run({
              attemptId: 2,
              storyId: reopened.storyId,
              paragraphIndex: 1,
              expectedGeneration: reopened.generation,
              text: Redacted.make(""),
            }),
          );
          yield* TestHost.settle;
          expect(savePlay.root.model()?._tag).toBe("SaveSucceeded");

          const readsBeforeClearCheck = store.readCount();
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 3,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: true,
            }),
          );
          yield* TestHost.settle;
          expect(store.readCount()).toBe(readsBeforeClearCheck + 1);
          const cleared = loadPlay.root.model();
          expect(cleared?._tag).toBe("Loaded");
          if (cleared?._tag === "Loaded") {
            expect(Redacted.value(cleared.note)).toBe("");
          }

          // Neither passage text nor note text appears in command or message logs.
          const logs = JSON.stringify({
            load: loadPlay.root.log(),
            save: savePlay.root.log(),
          });
          expect(logs).not.toContain(privateNote);
          expect(logs).not.toContain("Tea tea tea");
          expect(logs).not.toContain("astral clef");
        }).pipe(Effect.provide(store.commandLayer));

        // Hidden account row bytes remain completely untouched.
        expect(store.rows().get(ACCOUNT_STORY_ID)?.body).toEqual(
          accountRowBefore,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "maps open and save failures to closed reasons without leaking text",
    () =>
      Effect.gen(function* () {
        const store = yield* makeSqliteFixtureStore();

        yield* Effect.gen(function* () {
          const loadPlay = yield* Play.make(LoadRunner, {});
          const savePlay = yield* Play.make(SaveRunner, {});

          // Hidden account story is never exposed to guest margin editing.
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 1,
              storyId: ACCOUNT_STORY_ID,
              paragraphIndex: 0,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(loadPlay.root.model()).toEqual({
            _tag: "LoadFailed",
            loadAttemptId: 1,
            reason: "not_found",
          });

          // Out-of-bounds paragraph index fails with invalid_anchor.
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 99,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(loadPlay.root.model()).toEqual({
            _tag: "LoadFailed",
            loadAttemptId: 2,
            reason: "invalid_anchor",
          });

          // Save failure reasons map exhaustively and preserve committed state.
          const persistenceReasons: ReadonlyArray<LibraryPersistenceFailureReason> =
            [
              "disk_full",
              "corrupt",
              "unsupported_revision",
              "stale_commit",
              "unavailable",
            ];
          let attemptId = 1;
          for (const reason of persistenceReasons) {
            store.setCommitFailure(reason);
            savePlay.root.send(
              SaveRunnerMessage.Run({
                attemptId,
                storyId: FERRY_GUEST_ID,
                paragraphIndex: 1,
                expectedGeneration: StoryGeneration.make(1),
                text: Redacted.make(`Unsaved note ${reason}`),
              }),
            );
            yield* TestHost.settle;
            expect(savePlay.root.model()).toEqual({
              _tag: "SaveFailed",
              attemptId,
              reason,
            });
            attemptId += 1;
          }
          store.setCommitFailure(undefined);

          savePlay.root.send(
            SaveRunnerMessage.Run({
              attemptId,
              storyId: UNKNOWN_STORY_ID,
              paragraphIndex: 0,
              expectedGeneration: StoryGeneration.make(1),
              text: Redacted.make("Missing story note"),
            }),
          );
          yield* TestHost.settle;
          expect(savePlay.root.model()).toEqual({
            _tag: "SaveFailed",
            attemptId,
            reason: "not_found",
          });

          savePlay.root.send(
            SaveRunnerMessage.Run({
              attemptId: attemptId + 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 99,
              expectedGeneration: StoryGeneration.make(1),
              text: Redacted.make("Bad anchor note"),
            }),
          );
          yield* TestHost.settle;
          expect(savePlay.root.model()).toEqual({
            _tag: "SaveFailed",
            attemptId: attemptId + 1,
            reason: "invalid_anchor",
          });

          // Failed saves leave the original committed note intact.
          const library = yield* ReadingLibrary;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["1"]).toBe("Second lowercase tea after astral clef");
        }).pipe(Effect.provide(store.commandLayer));

        const allReasons: ReadonlyArray<MarginNoteFailureReason> = [
          "unavailable",
          "disk_full",
          "corrupt",
          "unsupported_revision",
          "stale_commit",
          "not_found",
          "invalid_anchor",
        ];
        for (const reason of allReasons) {
          expect(marginNoteFailureText[reason]).toMatch(
            /your text is still here/i,
          );
          expect(marginNoteLoadFailureText[reason].length).toBeGreaterThan(0);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "surfaces persistence read errors and recovers when reload is requested",
    () =>
      Effect.gen(function* () {
        const store = yield* makeSqliteFixtureStore();
        store.setReadFailure("unsupported_revision");

        yield* Effect.gen(function* () {
          const loadPlay = yield* Play.make(LoadRunner, {});
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: false,
            }),
          );
          yield* TestHost.settle;
          expect(loadPlay.root.model()).toEqual({
            _tag: "LoadFailed",
            loadAttemptId: 1,
            reason: "unsupported_revision",
          });

          store.setReadFailure(undefined);
          loadPlay.root.send(
            LoadRunnerMessage.Run({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: true,
            }),
          );
          yield* TestHost.settle;
          expect(loadPlay.root.model()?._tag).toBe("Loaded");
        }).pipe(Effect.provide(store.commandLayer));
      }).pipe(Effect.scoped),
  );

  it.live(
    "exports allowlisted library and margin span names without passage or note text",
    () =>
      Effect.gen(function* () {
        const store = yield* makeSqliteFixtureStore();
        const secretNote = "Confidential synthetic margin thought 551199";
        const deliveries = yield* captureOtlp(
          Effect.scoped(
            Effect.gen(function* () {
              const loadPlay = yield* Play.make(LoadRunner, {});
              const savePlay = yield* Play.make(SaveRunner, {});
              loadPlay.root.send(
                LoadRunnerMessage.Run({
                  loadAttemptId: 1,
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 1,
                  reload: false,
                }),
              );
              yield* TestHost.settle;
              const opened = loadPlay.root.model();
              expect(opened?._tag).toBe("Loaded");
              if (opened?._tag !== "Loaded") return;

              savePlay.root.send(
                SaveRunnerMessage.Run({
                  attemptId: 1,
                  storyId: opened.storyId,
                  paragraphIndex: 1,
                  expectedGeneration: opened.generation,
                  text: Redacted.make(secretNote),
                }),
              );
              yield* TestHost.settle;
              expect(savePlay.root.model()?._tag).toBe("SaveSucceeded");

              loadPlay.root.send(
                LoadRunnerMessage.Run({
                  loadAttemptId: 2,
                  storyId: FERRY_GUEST_ID,
                  paragraphIndex: 1,
                  reload: true,
                }),
              );
              yield* TestHost.settle;
              expect(loadPlay.root.model()?._tag).toBe("Loaded");
            }).pipe(Effect.provide(store.commandLayer)),
          ),
        );
        const spans = deliveries
          .filter((entry) => entry.url.endsWith("/v1/traces"))
          .flatMap((entry) => decodeOtlpTraces(entry.body).resourceSpans)
          .flatMap((resourceSpan) => resourceSpan.scopeSpans)
          .flatMap((scopeSpan) => scopeSpan.spans);

        const openCommands = spans.filter(
          (span) => span.name === "Library.openMarginNote",
        );
        expect(openCommands).toHaveLength(2);
        const [initialOpenCmd, reloadOpenCmd] = openCommands;
        expect(initialOpenCmd).toBeDefined();
        expect(reloadOpenCmd).toBeDefined();

        const initialOpen = spans.find(
          (span) =>
            span.name === "ReadingLibrary.open" &&
            span.traceId === initialOpenCmd?.traceId &&
            span.parentSpanId === initialOpenCmd.spanId,
        );
        expect(initialOpen).toBeDefined();
        expect(
          spans.some(
            (span) =>
              span.name === "ReadingLibrary.load" &&
              span.traceId === initialOpenCmd?.traceId &&
              span.parentSpanId === initialOpen?.spanId,
          ),
        ).toBe(true);

        const reloadSpan = spans.find(
          (span) =>
            span.name === "ReadingLibrary.reload" &&
            span.traceId === reloadOpenCmd?.traceId &&
            span.parentSpanId === reloadOpenCmd.spanId,
        );
        expect(reloadSpan).toBeDefined();
        expect(
          spans.some(
            (span) =>
              span.name === "ReadingLibrary.load" &&
              span.traceId === reloadOpenCmd?.traceId &&
              span.parentSpanId === reloadSpan?.spanId,
          ),
        ).toBe(true);
        expect(
          spans.some(
            (span) =>
              span.name === "ReadingLibrary.open" &&
              span.traceId === reloadOpenCmd?.traceId &&
              span.parentSpanId === reloadOpenCmd.spanId,
          ),
        ).toBe(true);

        const saveCmd = spans.find((span) => span.name === "Library.saveNote");
        expect(saveCmd).toBeDefined();
        expect(
          spans.some(
            (span) =>
              span.name === "ReadingLibrary.saveNote" &&
              span.traceId === saveCmd?.traceId &&
              span.parentSpanId === saveCmd.spanId,
          ),
        ).toBe(true);

        for (const span of spans) {
          expect(span.attributes).toEqual([]);
          expect(span.events).toEqual([]);
        }

        const serialized = JSON.stringify(deliveries);
        expect(serialized).not.toContain(secretNote);
        expect(serialized).not.toContain("The Ferry at Dawn");
        expect(serialized).not.toContain("Synthetic Fixture Author");
        expect(serialized).not.toContain("Tea tea tea");
        expect(serialized).not.toContain("astral clef");
      }),
  );
});
