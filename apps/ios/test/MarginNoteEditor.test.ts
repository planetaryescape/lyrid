import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { AccessibilityInfo } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Metric, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { TestClock } from "effect/testing";
import { UiSchema } from "effect/ui";
import { Locator, Play, Scene, Story, TestHost } from "effect/ui/testing";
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
  MarginNoteEvents,
  MarginNoteTarget,
  SaveMarginNote,
  SaveMarginNoteResult,
} from "../src/reader/MarginNoteCommand";
import { MarginNoteEditor } from "../src/reader/MarginNoteEditor";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";

const FIXTURE_BYTES = new Uint8Array(
  readFileSync(
    resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
  ),
);

const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");

interface CommitGate {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

function makeFixtureHarness() {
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
    let readFailure: LibraryPersistenceFailureReason | undefined;
    let commitFailure: LibraryPersistenceFailureReason | undefined;
    let nextCommitGate: CommitGate | undefined;
    let commitCount = 0;

    const read = Effect.fn("EditorFixturePersistence.read")(function* () {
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

    const commit = Effect.fn("EditorFixturePersistence.commit")(
      function* (request: {
        readonly expectedRevision: StoreRevision;
        readonly rows: ReadonlyArray<PersistedStoryRow>;
      }) {
        const gate = nextCommitGate;
        nextCommitGate = undefined;
        if (gate !== undefined) {
          yield* Deferred.succeed(gate.entered, undefined);
          yield* Deferred.await(gate.release);
        }
        commitCount += 1;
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
      },
    );

    const persistenceLayer = Layer.succeed(LibraryPersistence, {
      read: read(),
      commit,
    });
    const libraryLayer = ReadingLibraryLive.pipe(
      Layer.provide(persistenceLayer),
    );
    const layer = Layer.mergeAll(
      TestHost.layer(),
      TestDevice.layer("ios"),
      libraryLayer,
      LoadMarginNote.layer.pipe(Layer.provide(libraryLayer)),
      SaveMarginNote.layer.pipe(Layer.provide(libraryLayer)),
    );

    return {
      layer,
      commitCount: () => commitCount,
      setReadFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
        readFailure = reason;
      },
      setCommitFailure: (
        reason: LibraryPersistenceFailureReason | undefined,
      ) => {
        commitFailure = reason;
      },
      setNextCommitGate: (gate: CommitGate | undefined) => {
        nextCommitGate = gate;
      },
    };
  });
}

const HostMessage = UiSchema.TaggedEnum({
  EditorEvent: { event: MarginNoteEvents },
  SwitchTarget: { target: MarginNoteTarget },
  Reopen: {},
});

const EditorHost = Native.component({
  name: "MarginNoteEditorHost",
  props: MarginNoteTarget,
  model: Schema.Struct({
    target: MarginNoteTarget,
    open: Schema.Boolean,
    mountVersion: Schema.Int,
    events: Schema.Array(MarginNoteEvents),
  }),
  message: HostMessage,
  restore: false,
}).make({
  init: ($) => ({
    target: $.props,
    open: true,
    mountVersion: 1,
    events: [],
  }),
  update: {
    EditorEvent: ($, { event }) =>
      $.evolve({
        open: (open) => (event._tag === "Closed" ? false : open),
        events: (events) => [...events, event],
      }),
    SwitchTarget: ($, { target }) => $.evolve({ target, open: true }),
    Reopen: ($) =>
      $.evolve({
        open: true,
        mountVersion: (version) => version + 1,
      }),
  },
  view: (h, model) =>
    h.view.prop("testID", "editor-host").children(
      model.open &&
        MarginNoteEditor(h, {
          key: `editor-${model.mountVersion}`,
          props: model.target,
          onEmit: (event) => HostMessage.EditorEvent({ event }),
        }),
    ),
});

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

describe("MarginNoteEditor (Scene & Story)", () => {
  it.effect(
    "preserves edits typed during an in-flight save and only marks saved after matching durable ack",
    () =>
      Effect.gen(function* () {
        const scene = yield* Scene.make(MarginNoteEditor, {
          storyId: FERRY_GUEST_ID,
          paragraphIndex: 1,
        });

        scene
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Opening margin note…")
          .expectExact(
            LoadMarginNote.make({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: false,
            }),
          )
          // Resolve initial load.
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(1),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Initial note"),
            }),
          )
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("No unsaved changes.")
          // Type first draft and start explicit save (attempt 1).
          .fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft one",
          })
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Unsaved changes.")
          .fire(Locator.testId("margin-note-save"), "activate", {})
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saving on this device…")
          .expectExact(
            SaveMarginNote.make({
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              expectedGeneration: StoryGeneration.make(1),
              text: Redacted.make("Draft one"),
            }),
          )
          // Keep typing while attempt 1 is in flight.
          .fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft two while saving",
          })
          // Resolve attempt 1: must NOT claim saved and must keep "Draft two while saving".
          .resolve(
            SaveMarginNote,
            SaveMarginNoteResult.SaveSucceeded({
              attemptId: 1,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .emitted(
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Unsaved changes.");

        expect(
          scene.get(Locator.testId("margin-note-input")).props?.value,
        ).toBe("Draft two while saving");

        // Trigger attempt 2 and verify it uses generation 2 and the newer text.
        scene
          .fire(Locator.testId("margin-note-save"), "activate", {})
          .expectExact(
            SaveMarginNote.make({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              expectedGeneration: StoryGeneration.make(2),
              text: Redacted.make("Draft two while saving"),
            }),
          )
          .resolve(
            SaveMarginNote,
            SaveMarginNoteResult.SaveSucceeded({
              attemptId: 2,
              revision: StoreRevision.make(3),
              generation: StoryGeneration.make(3),
            }),
          )
          .emitted(
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              revision: StoreRevision.make(3),
              generation: StoryGeneration.make(3),
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saved on this device.");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "ignores stale load and save replies from superseded attempts",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(MarginNoteEditor, {
          storyId: FERRY_GUEST_ID,
          paragraphIndex: 1,
        });

        story
          .expectExact(
            LoadMarginNote.make({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: false,
            }),
          )
          // Late reply with wrong loadAttemptId is ignored.
          .send(
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 99,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(1),
              passage: Redacted.make("Stale passage"),
              note: Redacted.make("Stale note"),
            }),
          );
        expect(story.model.phase._tag).toBe("Loading");

        story
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(1),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Initial note"),
            }),
          )
          .send({
            _tag: "DraftChanged",
            text: Redacted.make("Unsaved draft"),
          })
          .send({ _tag: "SaveRequested" })
          .expectHas(SaveMarginNote)
          // Stale SaveSucceeded and SaveFailed from a different attemptId are ignored.
          .send(
            SaveMarginNoteResult.SaveSucceeded({
              attemptId: 99,
              revision: StoreRevision.make(9),
              generation: StoryGeneration.make(9),
            }),
          )
          .send(
            SaveMarginNoteResult.SaveFailed({
              attemptId: 99,
              reason: "disk_full",
            }),
          );

        expect(story.model.phase._tag).toBe("Loaded");
        if (story.model.phase._tag === "Loaded") {
          expect(story.model.phase.writeState._tag).toBe("SavingOnDevice");
          expect(Redacted.value(story.model.phase.draftText)).toBe(
            "Unsaved draft",
          );
        }

        // Resolving attempt 1 finishes cleanly.
        story
          .resolve(
            SaveMarginNote,
            SaveMarginNoteResult.SaveSucceeded({
              attemptId: 1,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .emitted(
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined);

        // Late failure arriving after SavedOnDevice cannot clobber SavedOnDevice.
        story.send(
          SaveMarginNoteResult.SaveFailed({
            attemptId: 1,
            reason: "unavailable",
          }),
        );
        expect(story.model.phase._tag).toBe("Loaded");
        if (story.model.phase._tag === "Loaded") {
          expect(story.model.phase.writeState._tag).toBe("SavedOnDevice");
        }
      }).pipe(Effect.scoped),
  );
});

describe("MarginNoteEditor (Play)", () => {
  it.effect(
    "debounces autosave at 700ms, exposes accessible controls, and redacts note text from logs",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();
        const privateDraft = "Private harbor reflection 482910";

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");

          const heading = play.root.get(Locator.testId("margin-note-heading"));
          expect(heading.props?.role).toBe("heading");

          const input = play.root.get(Locator.testId("margin-note-input"));
          expect(input.props?.accessibilityLabel).toBe("Margin note");
          expect(input.props?.accessibilityHint).toContain("paragraph");
          expect(input.props?.multiline).toBe(true);
          expect(input.props?.editable).toBe(true);
          expect(input.props?.value).toBe(
            "Second lowercase tea after astral clef",
          );

          const status = play.root.get(Locator.testId("margin-note-status"));
          expect(status.props?.role).toBe("status");
          expect(status.props?.accessibilityLiveRegion).toBe("polite");

          // Save button starts disabled when unchanged.
          expect(
            play.root.get(Locator.testId("margin-note-save")).props?.disabled,
          ).toBe(true);

          // First keystroke starts the 700ms autosave debounce.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "First partial draft",
          });
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-save")).props?.disabled,
          ).toBe(false);

          yield* TestClock.adjust("400 millis");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(0);

          // Second edit resets the 700ms debounce timer.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: privateDraft,
          });
          yield* TestClock.adjust("400 millis");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(0);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Unsaved changes.");

          // Remaining 300ms completes the 700ms debounce and commits durably.
          yield* TestClock.adjust("300 millis");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(1);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          expect(
            play.root.model()?.events.some((event) => event._tag === "Saved"),
          ).toBe(true);
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement === "Saved on this device.",
              ),
          ).toBe(true);

          // Close cleanly and reopen a fresh instance to verify durable reopen.
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            outcome: "saved",
          });

          play.root.send(HostMessage.Reopen());
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(privateDraft);

          // Protect note text and passage text from UI logs and device logs.
          const serialized = JSON.stringify({
            log: play.root.log(),
            device: device
              .log()
              .map((entry) =>
                entry._tag === "Command" || entry._tag === "AccessibilityEvent"
                  ? { ...entry, node: undefined }
                  : entry,
              ),
            events: play.root.model()?.events,
            target: play.root.model()?.target,
          });
          expect(serialized).not.toContain(privateDraft);
          expect(serialized).not.toContain("Tea tea tea");
          expect(serialized).not.toContain("astral clef");
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves edits typed during an in-flight commit and flushes on close without early saved claim",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");

          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "First version",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* Deferred.await(gate.entered);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saving on this device…");

          // Type newer text while the first SQLite commit is still running, then request Close.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Second version after close",
          });
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          // Must still be open waiting for durable acknowledgment of the newer draft.
          yield* play.expect(Locator.testId("margin-note-input")).toExist();

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          // Both commits completed in order before closing.
          expect(harness.commitCount()).toBe(2);
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            outcome: "saved",
          });

          const library = yield* ReadingLibrary;
          const reopened = yield* library.open(FERRY_GUEST_ID);
          expect(reopened.notes["0"]).toBe("Second version after close");
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves unsaved text on disk_full, supports explicit retry, and confirms discard on close",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();
        const unsaved = "Do not lose this thought on disk full";

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");

          harness.setCommitFailure("disk_full");

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: unsaved,
          });
          // Tapping Close attempts durable save first; on failure stays open with draft intact.
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/storage is full.*your text is still here/i);
          expect(
            play.root.get(Locator.testId("margin-note-status")).props?.role,
          ).toBe("alert");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(unsaved);
          expect(play.root.model()?.events).toEqual([]);

          // Autosave does not spin in a loop after SaveFailed.
          yield* TestClock.adjust("2 seconds");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(1);

          // Tapping Close while SaveFailed asks for explicit discard confirmation instead of losing text.
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-discard-confirm"))
            .toBeAbsent();
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(unsaved);

          // Once storage recovers, explicit Retry saves durably.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          // Verify explicit discard-and-close path when failure persists.
          harness.setCommitFailure("unavailable");
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Discarded draft",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/Couldn't save your note/i);
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.fire(
            Locator.testId("margin-note-discard-close"),
            "activate",
            {},
          );
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            outcome: "discarded",
          });

          // Last durably acknowledged note remains intact after discarding the failed edit.
          const library = yield* ReadingLibrary;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["0"]).toBe(unsaved);
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "flushes dirty notes immediately on blur and app background, and clears notes durably",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");

          // Blur flushes without waiting 700ms.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved on blur",
          });
          yield* play.fire(Locator.testId("margin-note-input"), "blur", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          // App background flushes cleared note without waiting 700ms.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "",
          });
          device.setAppState("background");
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          const library = yield* ReadingLibrary;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["1"]).toBeUndefined();
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "blocks editing on corrupt or hidden stories, allows retry load, and handles stale_commit",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();
        harness.setReadFailure("corrupt");

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/could not be read safely/i);
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();

          // Recover persistence and retry load.
          harness.setReadFailure(undefined);
          yield* play.fire(
            Locator.testId("margin-note-retry-load"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");

          // External write bumps StoryGeneration; saving from stale editor fails with stale_commit.
          const library = yield* ReadingLibrary;
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            expectedGeneration: StoryGeneration.make(1),
            text: "Concurrent note on another paragraph",
          });

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Preserved across stale commit",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/article changed.*your text is still here/i);
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Preserved across stale commit");

          // Switching target to a hidden account story blocks editing with not_found.
          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: ACCOUNT_STORY_ID, paragraphIndex: 0 },
            }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/isn't available/i);
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.live(
    "exports zero passage or margin note text through local OTLP telemetry",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();
        const secretNote = "Top secret margin draft 773311";
        const deliveries = yield* captureOtlp(
          Effect.scoped(
            Effect.gen(function* () {
              const play = yield* Play.make(EditorHost, {
                storyId: FERRY_GUEST_ID,
                paragraphIndex: 1,
              });
              yield* play
                .expect(Locator.testId("margin-note-status"))
                .toHaveText("No unsaved changes.");
              yield* play.fire(Locator.testId("margin-note-input"), "input", {
                value: secretNote,
              });
              yield* play.fire(
                Locator.testId("margin-note-save"),
                "activate",
                {},
              );
              yield* play
                .expect(Locator.testId("margin-note-status"))
                .toHaveText("Saved on this device.");
            }).pipe(Effect.provide(harness.layer)),
          ),
        );
        expect(
          deliveries.some((entry) => entry.url.includes("/v1/traces")),
        ).toBe(true);
        const serialized = JSON.stringify(deliveries);
        expect(serialized).not.toContain(secretNote);
        expect(serialized).not.toContain("Tea tea tea");
        expect(serialized).not.toContain("astral clef");
      }),
  );
});
