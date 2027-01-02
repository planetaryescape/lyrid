import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { AccessibilityInfo, Keyboard } from "@effect/ui-native/kit";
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
  SetParagraphHighlight,
  SaveMarginNoteResult,
} from "../src/reader/MarginNoteCommand";
import { MarginNoteEditor } from "../src/reader/MarginNoteEditor";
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
      SetParagraphHighlight.layer.pipe(Layer.provide(libraryLayer)),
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
  RequestClose: { navigation: Schema.String },
  SwitchAndRequestClose: {
    target: MarginNoteTarget,
    navigation: Schema.String,
  },
  SetCloseRequestId: { value: Schema.NullOr(NonNegativeInt) },
  SetIgnoreSwitchCancelWhileClosing: { value: Schema.Boolean },
  Reopen: {},
});

const EditorHost = Native.component({
  name: "MarginNoteEditorHost",
  props: MarginNoteTarget,
  model: Schema.Struct({
    target: MarginNoteTarget,
    open: Schema.Boolean,
    mountVersion: Schema.Int,
    closeRequestId: Schema.NullOr(NonNegativeInt),
    nextCloseRequestId: NonNegativeInt,
    pendingNavigation: Schema.NullOr(Schema.String),
    replayedNavigations: Schema.Array(Schema.String),
    ignoreSwitchCancelWhileClosing: Schema.Boolean,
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
    closeRequestId: null,
    nextCloseRequestId: 1,
    pendingNavigation: null,
    replayedNavigations: [],
    ignoreSwitchCancelWhileClosing: false,
    dismissBlocked: false,
    events: [],
  }),
  update: {
    EditorEvent: ($, { event }) => {
      const events = [...$.model.events, event];
      return MarginNoteEvents.match(event, {
        Saved: () => $.evolve({ events }),
        DismissGuardChanged: ({ blocked }) =>
          $.evolve({ dismissBlocked: blocked, events }),
        TargetSwitchCancelled: ({ storyId, paragraphIndex, rejectedTarget }) =>
          $.evolve({
            target: (target) =>
              !(
                $.model.ignoreSwitchCancelWhileClosing &&
                $.model.pendingNavigation !== null
              ) &&
              rejectedTarget.storyId.toLowerCase() ===
                target.storyId.toLowerCase() &&
              rejectedTarget.paragraphIndex === target.paragraphIndex
                ? { storyId, paragraphIndex }
                : target,
            events,
          }),
        CloseCancelled: () => $.evolve({ pendingNavigation: null, events }),
        Closed: () =>
          $.evolve({
            open: false,
            pendingNavigation: null,
            replayedNavigations:
              $.model.pendingNavigation === null
                ? $.model.replayedNavigations
                : [...$.model.replayedNavigations, $.model.pendingNavigation],
            events,
          }),
      });
    },
    SwitchTarget: ($, { target }) => $.evolve({ target, open: true }),
    RequestClose: ($, { navigation }) =>
      $.evolve({
        closeRequestId: $.model.nextCloseRequestId,
        nextCloseRequestId: (id) => id + 1,
        pendingNavigation: navigation,
      }),
    SwitchAndRequestClose: ($, { target, navigation }) =>
      $.evolve({
        target,
        open: true,
        closeRequestId: $.model.nextCloseRequestId,
        nextCloseRequestId: (id) => id + 1,
        pendingNavigation: navigation,
      }),
    SetCloseRequestId: ($, { value }) => $.evolve({ closeRequestId: value }),
    SetIgnoreSwitchCancelWhileClosing: ($, { value }) =>
      $.evolve({ ignoreSwitchCancelWhileClosing: value }),
    Reopen: ($) =>
      $.evolve({
        open: true,
        mountVersion: (version) => version + 1,
        closeRequestId: null,
        pendingNavigation: null,
      }),
  },
  view: (h, model) =>
    h.view.prop("testID", "editor-host").children(
      model.open &&
        MarginNoteEditor(h, {
          key: `editor-${model.mountVersion}`,
          props:
            model.closeRequestId === null
              ? model.target
              : { ...model.target, closeRequestId: model.closeRequestId },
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
              highlighted: false,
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
              highlighted: false,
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
              highlighted: false,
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

  it.effect(
    "emits CloseCancelled when editing during RefreshingForSave after a stale close flush",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(MarginNoteEditor, {
          storyId: FERRY_GUEST_ID,
          paragraphIndex: 1,
        });

        story
          .expectHas(LoadMarginNote)
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 1,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(1),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Initial note"),
              highlighted: false,
            }),
          )
          .send({
            _tag: "DraftChanged",
            text: Redacted.make("Draft one"),
          })
          .emitted(
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: true,
            }),
          )
          .send({ _tag: "CloseRequested" })
          .resolve(Keyboard.Dismiss, undefined)
          .expectHas(SaveMarginNote)
          .resolve(
            SaveMarginNote,
            SaveMarginNoteResult.SaveFailed({
              attemptId: 1,
              reason: "stale_commit",
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .send({ _tag: "SaveRequested" })
          .expectExact(
            LoadMarginNote.make({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              reload: true,
            }),
          )
          .send({
            _tag: "DraftChanged",
            text: Redacted.make("Draft two during refresh"),
          })
          .emitted(
            MarginNoteEvents.CloseCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
            }),
          )
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(2),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Initial note"),
              highlighted: false,
            }),
          )
          .expectExact(
            SaveMarginNote.make({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              expectedGeneration: StoryGeneration.make(2),
              text: Redacted.make("Draft two during refresh"),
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
          .resolve(AccessibilityInfo.Announce, undefined);

        expect(story.model.phase._tag).toBe("Loaded");
        if (story.model.phase._tag === "Loaded") {
          expect(story.model.phase.writeState._tag).toBe("SavedOnDevice");
          expect(Redacted.value(story.model.phase.draftText)).toBe(
            "Draft two during refresh",
          );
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

  it.effect(
    "flushes dirty edits on host closeRequestId, replays navigation on Closed, and ignores zero or cleared ids",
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

          // Setting closeRequestId to 0 does not trigger a close.
          play.root.send(HostMessage.SetCloseRequestId({ value: 0 }));
          yield* TestHost.settle;
          yield* play.expect(Locator.testId("margin-note-input")).toExist();

          // Dirty draft inside 700ms debounce flushes durably on host closeRequestId and replays navigation.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Flushed by host back request",
          });
          expect(play.root.model()?.dismissBlocked).toBe(true);
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-after-save" }),
          );
          yield* TestHost.settle;

          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.dismissBlocked).toBe(false);
          expect(play.root.model()?.replayedNavigations).toEqual([
            "back-after-save",
          ]);
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            outcome: "saved",
          });

          // Clean reopen closes immediately on host closeRequestId with outcome "clean".
          const library = yield* ReadingLibrary;
          yield* library.reload;
          expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
            "Flushed by host back request",
          );

          play.root.send(HostMessage.Reopen());
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("No unsaved changes.");
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-clean" }),
          );
          yield* TestHost.settle;

          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual([
            "back-after-save",
            "back-clean",
          ]);
          expect(play.root.model()?.events.at(-1)).toEqual({
            _tag: "Closed",
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            outcome: "clean",
          });

          // LoadFailed also closes cleanly on host closeRequestId.
          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: ACCOUNT_STORY_ID, paragraphIndex: 0 },
            }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/isn't available/i);
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-load-failed" }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.open).toBe(false);
          expect(play.root.model()?.replayedNavigations).toEqual([
            "back-after-save",
            "back-clean",
            "back-load-failed",
          ]);
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "emits CloseCancelled on KeepEditing, DraftChanged, and TargetChanged without replaying cancelled navigation or losing edits",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeFixtureHarness();
        const privateDraft = "Private draft preserved across cancelled back";

        yield* Effect.gen(function* () {
          const play = yield* Play.make(EditorHost, {
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          const closeCancellations = () =>
            play.root
              .model()
              ?.events.filter((event) => event._tag === "CloseCancelled");

          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Ready to write.");

          // 1. DraftChanged while an in-flight save has a pending host close cancels the close and preserves new typing.
          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "First in-flight draft",
          });
          play.root.send(
            HostMessage.RequestClose({ navigation: "deep-link-in-flight" }),
          );
          yield* TestHost.settle;
          yield* Deferred.await(gate.entered);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: privateDraft,
          });
          expect(closeCancellations()).toEqual([
            MarginNoteEvents.CloseCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
            }),
          ]);
          expect(play.root.model()?.pendingNavigation).toBeNull();

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          expect(play.root.model()?.open).toBe(true);
          expect(play.root.model()?.replayedNavigations).toEqual([]);
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Unsaved changes.");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(privateDraft);

          // 2. SaveFailed: overlapping host close keeps latest navigation without cancelling, KeepEditing cancels it,
          // and resetting closeRequestId to 0 or omitted does not re-trigger close.
          harness.setCommitFailure("disk_full");
          play.root.send(HostMessage.RequestClose({ navigation: "back-1" }));
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/storage is full.*your text is still here/i);
          expect(play.root.model()?.pendingNavigation).toBe("back-1");

          play.root.send(HostMessage.RequestClose({ navigation: "back-2" }));
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          expect(closeCancellations()).toHaveLength(1);
          expect(play.root.model()?.pendingNavigation).toBe("back-2");

          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(closeCancellations()).toHaveLength(2);
          expect(play.root.model()?.pendingNavigation).toBeNull();
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(privateDraft);

          play.root.send(HostMessage.SetCloseRequestId({ value: 0 }));
          yield* TestHost.settle;
          play.root.send(HostMessage.SetCloseRequestId({ value: null }));
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-confirm"))
            .toBeAbsent();

          // 3. DraftChanged while SaveFailed holds a pending close cancels the close and preserves the edit.
          play.root.send(HostMessage.RequestClose({ navigation: "back-3" }));
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          const editedDraft = `${privateDraft} edited`;
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: editedDraft,
          });
          expect(closeCancellations()).toHaveLength(3);
          expect(play.root.model()?.pendingNavigation).toBeNull();

          // Recover storage, save editedDraft, and close manually: zero cancelled navigations replay.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual([]);

          const library = yield* ReadingLibrary;
          expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
            editedDraft,
          );

          // 4. TargetChanged superseding a pending host close emits CloseCancelled and never leaks closeRequestId into rejectedTarget.
          play.root.send(HostMessage.Reopen());
          yield* TestHost.settle;
          harness.setCommitFailure("unavailable");
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft superseded by target switch",
          });
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-superseded" }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.pendingNavigation).toBe("back-superseded");

          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          expect(closeCancellations()).toHaveLength(4);
          expect(play.root.model()?.pendingNavigation).toBeNull();
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Switch paragraphs without saving/i);

          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.events.at(-1)).toEqual(
            MarginNoteEvents.TargetSwitchCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );

          // Explicit discard on a subsequent host close replays only that close's navigation.
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-discard" }),
          );
          yield* TestHost.settle;
          yield* play.fire(
            Locator.testId("margin-note-discard-close"),
            "activate",
            {},
          );
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual([
            "back-discard",
          ]);
          expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
            editedDraft,
          );

          const serialized = JSON.stringify({
            log: play.root.log(),
            events: play.root.model()?.events,
          });
          expect(serialized).not.toContain(privateDraft);
          expect(serialized).not.toContain("Draft superseded by target switch");
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves pending host close across RefreshingForSave conflict and clears it on cancellation",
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

          const library = yield* ReadingLibrary;
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            expectedGeneration: StoryGeneration.make(1),
            text: "External note causing conflict",
          });

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Local draft during host back",
          });
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-conflict" }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/article changed.*your text is still here/i);

          // Retry enters RefreshingForSave -> Conflict while preserving the pending host close.
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-conflict-saved"))
            .toHaveText("External note causing conflict");
          expect(play.root.model()?.pendingNavigation).toBe("back-conflict");

          // Requesting close again prompts discard; KeepEditing cancels the pending navigation.
          play.root.send(
            HostMessage.RequestClose({ navigation: "back-conflict" }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.pendingNavigation).toBeNull();
          expect(play.root.model()?.events.at(-1)).toEqual(
            MarginNoteEvents.CloseCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
            }),
          );

          // Resolving with "Keep my draft" and closing manually saves locally without replaying cancelled back.
          yield* play.fire(
            Locator.testId("margin-note-keep-draft"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual([]);
          expect((yield* library.open(FERRY_GUEST_ID)).notes["1"]).toBe(
            "Local draft during host back",
          );
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reconciles host target without losing drafts when closeRequestId and target change together",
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

          // 1. Dirty Editing + simultaneous target switch and closeRequestId while commit is gated:
          // editor starts saving p0, rejects p1 so host reconciles back to p0, and typing cancels close without losing edits.
          const gate: CommitGate = {
            entered: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
          };
          harness.setNextCommitGate(gate);

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft v1 on p0",
          });
          play.root.send(
            HostMessage.SwitchAndRequestClose({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
              navigation: "back-with-switch-1",
            }),
          );
          yield* TestHost.settle;
          yield* Deferred.await(gate.entered);

          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          expect(play.root.model()?.pendingNavigation).toBe(
            "back-with-switch-1",
          );

          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Draft v2 kept on p0",
          });
          expect(play.root.model()?.pendingNavigation).toBeNull();
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          expect(play.root.model()?.open).toBe(true);
          expect(play.root.model()?.replayedNavigations).toEqual([]);
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Draft v2 kept on p0");

          // 2. SaveFailed with an earlier pending switch (p1) superseded by simultaneous p2 + closeRequestId:
          // emits TargetSwitchCancelled for p2 (the host's current target), restores host to p0, and KeepEditing keeps p0 draft.
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(/storage is full.*your text is still here/i);

          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          play.root.send(
            HostMessage.SwitchAndRequestClose({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 2 },
              navigation: "back-with-switch-2",
            }),
          );
          yield* TestHost.settle;

          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(/Leave without saving/i);
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.pendingNavigation).toBeNull();
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Draft v2 kept on p0");

          // 3. Even when a host ignores TargetSwitchCancelled while closing, CloseCancelled reconciles the mismatched target back to p0.
          play.root.send(
            HostMessage.SetIgnoreSwitchCancelWhileClosing({ value: true }),
          );
          yield* TestHost.settle;

          play.root.send(
            HostMessage.SwitchAndRequestClose({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
              navigation: "back-with-deferred-reconcile",
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });

          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.pendingNavigation).toBeNull();
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
          });
          expect(play.root.model()?.events.slice(-2)).toEqual([
            MarginNoteEvents.CloseCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
            }),
            MarginNoteEvents.TargetSwitchCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          ]);

          // After recovery and retrying p0, switching to p1 now works cleanly and no cancelled navigation replays.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");

          play.root.send(
            HostMessage.SwitchTarget({
              target: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.target).toEqual({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
          });
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");

          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-input")).toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual([]);

          const library = yield* ReadingLibrary;
          expect((yield* library.open(FERRY_GUEST_ID)).notes["0"]).toBe(
            "Draft v2 kept on p0",
          );
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sets explicit paper-ink contrast on all controls and input placeholder across load failure, save failure, and conflict",
    () =>
      Effect.gen(function* () {
        const scene = yield* Scene.make(MarginNoteEditor, {
          storyId: FERRY_GUEST_ID,
          paragraphIndex: 1,
        });

        // LoadFailed recovery buttons carry explicit dark ink tint.
        scene
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.LoadFailed({
              loadAttemptId: 1,
              reason: "unavailable",
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined);
        expect(
          scene.get(Locator.testId("margin-note-retry-load")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("margin-note-close")).props?.tintColor,
        ).toBe("#252b22");

        // Retry load -> Loaded: input placeholder and Save/Close controls carry explicit paper ink.
        scene
          .fire(Locator.testId("margin-note-retry-load"), "activate", {})
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 2,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(1),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Initial note"),
              highlighted: false,
            }),
          );
        expect(
          scene.get(Locator.testId("margin-note-input")).props
            ?.placeholderTextColor,
        ).toBe("#5e6659");
        expect(
          scene.get(Locator.testId("margin-note-save")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("margin-note-close")).props?.tintColor,
        ).toBe("#252b22");

        // SaveFailed + Close discard prompt: Retry, Keep writing, and destructive Leave without saving carry explicit tints.
        scene
          .fire(Locator.testId("margin-note-input"), "input", {
            value: "Local draft",
          })
          .emitted(
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              blocked: true,
            }),
          )
          .fire(Locator.testId("margin-note-save"), "activate", {})
          .resolve(
            SaveMarginNote,
            SaveMarginNoteResult.SaveFailed({
              attemptId: 1,
              reason: "stale_commit",
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .fire(Locator.testId("margin-note-close"), "activate", {})
          .resolve(Keyboard.Dismiss, undefined)
          .resolve(AccessibilityInfo.Announce, undefined);
        expect(
          scene.get(Locator.testId("margin-note-retry")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("margin-note-keep-editing")).props
            ?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("margin-note-discard-close")).props
            ?.tintColor,
        ).toBe("#8c2d19");

        // Retry after stale_commit -> Conflict: Keep my draft and Use saved version carry explicit tints.
        scene
          .fire(Locator.testId("margin-note-retry"), "activate", {})
          .resolve(
            LoadMarginNote,
            LoadMarginNoteResult.Loaded({
              loadAttemptId: 3,
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 1,
              generation: StoryGeneration.make(2),
              passage: Redacted.make("𝄞 Tea tea tea"),
              note: Redacted.make("Other device edit"),
              highlighted: false,
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined);
        expect(
          scene.get(Locator.testId("margin-note-keep-draft")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("margin-note-use-saved")).props?.tintColor,
        ).toBe("#252b22");
      }).pipe(Effect.scoped),
  );
});
