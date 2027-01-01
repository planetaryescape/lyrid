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
    let readCount = 0;
    let readFailure: LibraryPersistenceFailureReason | undefined;
    let commitFailure: LibraryPersistenceFailureReason | undefined;
    let commitRevisionOverride: number | undefined;
    let nextCommitGate: CommitGate | undefined;
    let commitCount = 0;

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
      if (commitRevisionOverride !== undefined) {
        const badRevision = StoreRevision.make(commitRevisionOverride, {
          disableChecks: true,
        });
        commitRevisionOverride = undefined;
        return { revision: badRevision };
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
    const layer = Layer.mergeAll(
      TestHost.layer(),
      TestDevice.layer("ios"),
      libraryLayer,
      LoadMarginNote.layer.pipe(Layer.provide(libraryLayer)),
      SaveMarginNote.layer.pipe(Layer.provide(libraryLayer)),
    );

    return {
      layer,
      readCount: () => readCount,
      commitCount: () => commitCount,
      setReadFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
        readFailure = reason;
      },
      setCommitFailure: (
        reason: LibraryPersistenceFailureReason | undefined,
      ) => {
        commitFailure = reason;
      },
      setCommitRevisionOverride: (revision: number | undefined) => {
        commitRevisionOverride = revision;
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
    dismissBlocked: Schema.Boolean,
    events: Schema.Array(MarginNoteEvents),
  }),
  message: HostMessage,
  restore: false,
}).make({
  init: ($) => ({
    target: $.props,
    open: true,
    mountVersion: 1,
    dismissBlocked: false,
    events: [],
  }),
  update: {
    EditorEvent: ($, { event }) =>
      $.evolve({
        target: (target) =>
          event._tag === "TargetSwitchCancelled" &&
          event.rejectedTarget.storyId.toLowerCase() ===
            target.storyId.toLowerCase() &&
          event.rejectedTarget.paragraphIndex === target.paragraphIndex
            ? { storyId: event.storyId, paragraphIndex: event.paragraphIndex }
            : target,
        open: (open) => (event._tag === "Closed" ? false : open),
        dismissBlocked: (blocked) =>
          event._tag === "DismissGuardChanged" ? event.blocked : blocked,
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

describe("MarginNoteEditor (Scene & Story)", () => {
  it.effect(
    "preserves edits typed during an in-flight save, aligns busy labels, and updates dismiss guard",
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
          .fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft one",
          })
          .emitted(
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: true,
            }),
          )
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
          );

        // Disabled save button during in-flight save has aligned visible and a11y labels.
        const savingButton = scene.get(Locator.testId("margin-note-save"));
        expect(savingButton.props?.disabled).toBe(true);
        expect(savingButton.props?.label).toBe("Saving…");
        expect(savingButton.props?.accessibilityLabel).toBe(
          "Saving margin note",
        );

        // Keep typing while attempt 1 is in flight: save button becomes enabled with aligned "Save changes".
        scene.fire(Locator.testId("margin-note-input"), "input", {
          value: "Draft two while saving",
        });
        const dirtyWhileSavingButton = scene.get(
          Locator.testId("margin-note-save"),
        );
        expect(dirtyWhileSavingButton.props?.disabled).toBe(false);
        expect(dirtyWhileSavingButton.props?.label).toBe("Save changes");
        expect(dirtyWhileSavingButton.props?.accessibilityLabel).toBe(
          "Save changes to margin note",
        );

        // Resolve attempt 1: must NOT claim saved and must keep "Draft two while saving".
        scene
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

        // Trigger attempt 2 and verify it uses generation 2 and clears dismiss guard on ack.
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
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: false,
            }),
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
          .emitted(
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: true,
            }),
          )
          .send({ _tag: "SaveRequested" })
          .expectHas(SaveMarginNote)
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
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: false,
            }),
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined);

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
    "debounces autosave at 700ms, wraps action buttons for accessibility, and redacts logs",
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
          expect(play.root.model()?.dismissBlocked).toBe(false);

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

          // Action row wraps for Dynamic Type accessibility sizes.
          const saveButton = play.root.get(Locator.testId("margin-note-save"));
          expect(saveButton.props?.disabled).toBe(true);
          expect(saveButton.parent?.props).toMatchObject({
            flexDirection: "row",
            flexWrap: "wrap",
          });

          // First keystroke starts the 700ms debounce and blocks interactive dismissal.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "First partial draft",
          });
          expect(play.root.model()?.dismissBlocked).toBe(true);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Unsaved changes.");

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

          // Remaining 300ms completes the 700ms debounce and unblocks dismissal.
          yield* TestClock.adjust("300 millis");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(1);
          expect(play.root.model()?.dismissBlocked).toBe(false);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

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

          // Reload from persisted rows before reopening a fresh editor instance.
          const readsBeforeReload = harness.readCount();
          yield* (yield* ReadingLibrary).reload;
          expect(harness.readCount()).toBe(readsBeforeReload + 1);

          play.root.send(HostMessage.Reopen());
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(privateDraft);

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
    "preserves edits typed during an in-flight commit and flushes on close with aligned labels",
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

          // Type newer text while first commit is in flight, then request Close.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Second version after close",
          });
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          const closeButton = play.root.get(
            Locator.testId("margin-note-close"),
          );
          expect(closeButton.props?.disabled).toBe(true);
          expect(closeButton.props?.label).toBe("Saving…");
          expect(closeButton.props?.accessibilityLabel).toBe(
            "Saving margin note before closing",
          );
          expect(play.root.model()?.dismissBlocked).toBe(true);

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          expect(harness.commitCount()).toBe(2);
          expect(play.root.model()?.dismissBlocked).toBe(false);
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
    "recovers stale_commit from another paragraph without overwriting it and surfaces conflict on same-paragraph edit",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");

          // Case 1: another paragraph (0) changes externally -> stale_commit on paragraph 1.
          const library = yield* ReadingLibrary;
          const otherParagraphSave = yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            expectedGeneration: StoryGeneration.make(1),
            text: "Concurrent note on paragraph zero",
          });

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Recovered paragraph one note",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/article changed.*your text is still here/i);

          // Retry refreshes generation via reload and saves cleanly since paragraph 1 did not change.
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          const afterOtherParagraph = yield* library.open(FERRY_GUEST_ID);
          expect(afterOtherParagraph.notes["0"]).toBe(
            "Concurrent note on paragraph zero",
          );
          expect(afterOtherParagraph.notes["1"]).toBe(
            "Recovered paragraph one note",
          );
          expect(afterOtherParagraph.generation).toBeGreaterThan(
            otherParagraphSave.generation,
          );

          // Case 2: same paragraph (1) changes externally -> Retry must NOT silently overwrite it.
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            expectedGeneration: afterOtherParagraph.generation,
            text: "External edit on paragraph one",
          });

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "My conflicting local draft",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/article changed.*your text is still here/i);

          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/changed elsewhere.*Your draft is still here/i);
          yield* play
            .expect(Locator.testId("margin-note-conflict-saved"))
            .toHaveText("External edit on paragraph one");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("My conflicting local draft");
          expect(play.root.model()?.dismissBlocked).toBe(true);
          // External edit is still untouched on disk.
          expect((yield* library.open(FERRY_GUEST_ID)).notes["1"]).toBe(
            "External edit on paragraph one",
          );

          // Explicitly choosing "Keep my draft" saves over the external edit at the fresh generation.
          yield* play.fire(
            Locator.testId("margin-note-keep-draft"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          expect((yield* library.open(FERRY_GUEST_ID)).notes["1"]).toBe(
            "My conflicting local draft",
          );

          // Case 3: another same-paragraph conflict resolved by choosing "Use saved version".
          const latest = yield* library.open(FERRY_GUEST_ID);
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            expectedGeneration: latest.generation,
            text: "Newer saved note to adopt",
          });
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft to replace with saved",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-conflict-saved"))
            .toHaveText("Newer saved note to adopt");

          yield* play.fire(
            Locator.testId("margin-note-use-saved"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Newer saved note to adopt");
          expect(play.root.model()?.dismissBlocked).toBe(false);
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "recovers from fail-closed corrupt save via reload while preserving draft text",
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

          // Force ReadingLibrary.saveNote to failClosed with corrupt on a bad commit revision.
          harness.setCommitRevisionOverride(0);
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Survived fail-closed corrupt commit",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/could not be read safely.*your text is still here/i);
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Survived fail-closed corrupt commit");

          // Retry reloads ReadingLibrary under writeLock, refreshes generation, and commits durably.
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          const library = yield* ReadingLibrary;
          expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
            "Survived fail-closed corrupt commit",
          );
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "flushes dirty and in-flight drafts on TargetChanged without same-story stale generation race",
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

          // Switching target while dirty (inside 700ms debounce) flushes p0 before opening p1.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Flushed before switching to p1",
          });
          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");

          // Typing while an in-flight commit has a pending TargetChanged preserves both newer draft and pending switch.
          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "In-flight p1 draft one",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* Deferred.await(gate.entered);

          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 2 },
            }),
          );
          yield* TestHost.settle;
          // User types a second revision on p1 while attempt 1 is still committing.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "In-flight p1 draft two before switching to p2",
          });
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("In-flight p1 draft two before switching to p2");

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          // Both p1 revisions committed at sequential generations before opening p2; saving p2 succeeds cleanly.
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
          });
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved cleanly on p2",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          const library = yield* ReadingLibrary;
          yield* library.reload;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["0"]).toBe("Flushed before switching to p1");
          expect(doc.notes["1"]).toBe(
            "In-flight p1 draft two before switching to p2",
          );
          expect(doc.notes["2"]).toBe("Saved cleanly on p2");
          expect(
            play.root
              .model()
              ?.events.filter((event) => event._tag === "Saved")
              .map((event) => event.paragraphIndex),
          ).toEqual([0, 1, 1, 2]);
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "supersedes overlapping target switches without reverting the latest target and reports explicit cancellation",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          const switchTo = (paragraphIndex: number) =>
            Effect.sync(() =>
              play.root.send(
                HostMessage.SwitchTarget({
                  target: { storyId: FERRY_GUEST_ID, paragraphIndex },
                }),
              ),
            ).pipe(Effect.andThen(TestHost.settle));
          const cancelledSwitches = () =>
            play.root
              .model()
              ?.events.filter(
                (event) => event._tag === "TargetSwitchCancelled",
              );

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");

          // Overlapping p0 -> p1 -> p2 while p0 is saving must not emit TargetSwitchCancelled or revert p2.
          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved before overlapping switch",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* Deferred.await(gate.entered);

          yield* switchTo(1);
          yield* switchTo(2);
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
          });

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
          });
          expect(cancelledSwitches()).toEqual([]);

          // Overlapping p2 -> p1 -> p0 while SaveFailed keeps p0 pending without cancelling p1,
          // and explicit KeepEditing / CloseRequested cancels only the active p0 target.
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Unsaved p2 draft on failure",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/storage is full/i);

          const cancelledP0 = {
            _tag: "TargetSwitchCancelled",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
            rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 0 },
          };

          yield* switchTo(1);
          yield* switchTo(0);
          expect(cancelledSwitches()).toEqual([]);
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });

          // Explicit KeepEditing emits TargetSwitchCancelled for p0 and restores host to p2.
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
          });
          expect(cancelledSwitches()).toEqual([cancelledP0]);
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Unsaved p2 draft on failure");

          // Explicit CloseRequested superseding p2 -> p1 -> p0 cancels p0 and shows close discard prompt.
          yield* switchTo(1);
          yield* switchTo(0);
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 2,
          });
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          expect(cancelledSwitches()).toEqual([cancelledP0, cancelledP0]);

          // Confirming discard after overlapping p2 -> p1 -> p0 opens p0 (the latest target) cleanly.
          yield* switchTo(1);
          yield* switchTo(0);
          yield* play.fire(
            Locator.testId("margin-note-discard-close"),
            "activate",
            {},
          );
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved before overlapping switch");

          const library = yield* ReadingLibrary;
          yield* library.reload;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["0"]).toBe("Saved before overlapping switch");
          expect(doc.notes["2"]).toBeUndefined();
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "settles cleanly when a draft is reverted back to committed text before an in-flight save fails",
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

          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);
          harness.setCommitFailure("disk_full");

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Temporary edit",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* Deferred.await(gate.entered);

          // Revert back to the exact committed note before disk_full returns.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Second lowercase tea after astral clef",
          });

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          // No false SaveFailed alert, no false announcement, and Close exits cleanly without discard prompt.
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          expect(play.root.model()?.dismissBlocked).toBe(false);
          expect(device.log().some((entry) => entry._tag === "Announce")).toBe(
            false,
          );

          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            outcome: "clean",
          });
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves unsaved text on disk_full, confirms discard on close or target switch, and supports retry",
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
          expect(play.root.model()?.dismissBlocked).toBe(true);

          // Autosave does not spin in a loop after SaveFailed.
          yield* TestClock.adjust("2 seconds");
          yield* TestHost.settle;
          expect(harness.commitCount()).toBe(1);

          // TargetChanged while SaveFailed prompts discard; KeepEditing emits TargetSwitchCancelled so host syncs back to p0.
          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Switch paragraphs without saving/i);
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "TargetSwitchCancelled",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
          });
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(unsaved);

          // Editing draft while a switch is pending in SaveFailed also notifies host to stay on p0.
          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          const refined = `${unsaved}!`;
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: refined,
          });
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });

          // Once storage recovers, saving p0 succeeds and re-selecting p1 now fires cleanly without desync.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");

          // Verify explicit discard-and-close path when failure persists on p1.
          harness.setCommitFailure("unavailable");
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Discarded draft",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.fire(
            Locator.testId("margin-note-discard-close"),
            "activate",
            {},
          );
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.dismissBlocked).toBe(false);
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            outcome: "discarded",
          });

          const library = yield* ReadingLibrary;
          yield* library.reload;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["0"]).toBe(refined);
          expect(doc.notes["1"]).toBe("Second lowercase tea after astral clef");
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "flushes dirty notes on blur and background without announcing in background, and clears notes durably",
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

          // Blur flushes without waiting 700ms and announces while active.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved on blur",
          });
          yield* play.fire(Locator.testId("margin-note-input"), "blur", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          const announcementsAfterBlur = device
            .log()
            .filter((entry) => entry._tag === "Announce").length;
          expect(announcementsAfterBlur).toBe(1);

          // App background flushes cleared note without waiting 700ms and without speaking in background.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "",
          });
          device.setAppState("background");
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          expect(
            device.log().filter((entry) => entry._tag === "Announce").length,
          ).toBe(announcementsAfterBlur);

          const library = yield* ReadingLibrary;
          const doc = yield* library.open(FERRY_GUEST_ID);
          expect(doc.notes["1"]).toBeUndefined();
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "blocks editing on corrupt or hidden stories and recovers after retry load",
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

          harness.setReadFailure(undefined);
          yield* play.fire(
            Locator.testId("margin-note-retry-load"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");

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
    "exports allowlisted margin and library span names without passage or note text",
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
        const spans = deliveries
          .filter((entry) => entry.url.endsWith("/v1/traces"))
          .flatMap((entry) => decodeOtlpTraces(entry.body).resourceSpans)
          .flatMap((resourceSpan) => resourceSpan.scopeSpans)
          .flatMap((scopeSpan) => scopeSpan.spans);

        const openCmd = spans.find(
          (span) => span.name === "Library.openMarginNote",
        );
        expect(openCmd).toBeDefined();
        const openSpan = spans.find(
          (span) =>
            span.name === "ReadingLibrary.open" &&
            span.traceId === openCmd?.traceId &&
            span.parentSpanId === openCmd.spanId,
        );
        expect(openSpan).toBeDefined();
        expect(
          spans.some(
            (span) =>
              span.name === "ReadingLibrary.load" &&
              span.traceId === openCmd?.traceId &&
              span.parentSpanId === openSpan?.spanId,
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
