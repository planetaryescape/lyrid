import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { AccessibilityInfo } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Metric, Redacted, Schema, Struct } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { UiSchema } from "effect/ui";
import { Locator, Play, Scene, TestHost } from "effect/ui/testing";
import {
  type GuestStoryDocument,
  projectGuestStoryDocument,
  StoryGeneration,
} from "../src/library/LibraryModels";
import {
  type LibraryCommitRequest,
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import { ReadingLibraryLive } from "../src/library/ReadingLibrary";
import {
  GuestReaderCommandsLive,
  GuestReaderEvents,
  GuestReaderLoadResult,
  LoadGuestDocument,
} from "../src/reader/GuestReaderCommand";
import { GuestReaderScreen } from "../src/reader/GuestReaderScreen";
import { MarginNoteEvents } from "../src/reader/MarginNoteCommand";
import { MarginNoteEditor } from "../src/reader/MarginNoteEditor";
import { PARAGRAPH_EVENT_VERSION } from "../src/reader/ParagraphView";
import {
  decodeLibrarySnapshot,
  decodeStory,
  encodeStoredStoryRow,
  type Story,
} from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";

const FIXTURE_BYTES = new Uint8Array(
  readFileSync(
    resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
  ),
);

const MINIMAL_GUEST_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const LONG_GUEST_ID = StoryId.make("E456789A-BCDE-4F01-8234-56789ABCDEF0");

function makeSyntheticHarness(extraStories: ReadonlyArray<Story> = []) {
  return Effect.gen(function* () {
    const fixtureStories = yield* decodeLibrarySnapshot({
      _tag: "legacyJson",
      userVersion: 0,
      payload: FIXTURE_BYTES,
    });
    const allStories = [...fixtureStories, ...extraStories];
    const encodedRows = yield* Effect.forEach(allStories, (story, index) =>
      encodeStoredStoryRow(story, allStories.length - index),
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

    const read = Effect.fnUntraced(function* () {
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

    const commit = Effect.fnUntraced(function* (request: LibraryCommitRequest) {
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
      currentRevision = StoreRevision.make(currentRevision + 1, {
        disableChecks: true,
      });
      return { revision: currentRevision };
    });

    const persistenceLayer = Layer.succeed(LibraryPersistence, {
      read: read(),
      commit,
    });

    const makeRuntimeLayer = () => {
      const libraryLayer = ReadingLibraryLive.pipe(
        Layer.provide(persistenceLayer),
      );
      return Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        libraryLayer,
        GuestReaderCommandsLive.pipe(Layer.provide(libraryLayer)),
      );
    };

    const ferryStory = fixtureStories.find((s) => s.id === FERRY_GUEST_ID);
    if (ferryStory === undefined) {
      throw new Error("Expected Ferry fixture story");
    }

    return {
      ferryDocument: projectGuestStoryDocument(
        ferryStory,
        2,
        StoryGeneration.make(1),
      ),
      makeRuntimeLayer,
      setReadFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
        readFailure = reason;
      },
      setCommitFailure: (
        reason: LibraryPersistenceFailureReason | undefined,
      ) => {
        commitFailure = reason;
      },
      setRows: (nextRows: ReadonlyArray<PersistedStoryRow>) => {
        rows.clear();
        for (const row of nextRows) {
          rows.set(row.id, {
            id: row.id,
            rank: row.rank,
            body: new Uint8Array(row.body),
          });
        }
        currentRevision = StoreRevision.make(currentRevision + 1, {
          disableChecks: true,
        });
      },
    };
  });
}

const ReaderHostMessage = UiSchema.TaggedEnum({
  SwitchStory: { storyId: StoryId },
  ReaderEvent: { event: GuestReaderEvents },
});

const ReaderHost = Native.component({
  name: "GuestReaderStoryHost",
  props: Schema.Struct({ storyId: StoryId }),
  model: Schema.Struct({
    storyId: StoryId,
    dismissBlocked: Schema.Boolean,
  }),
  message: ReaderHostMessage,
  restore: false,
}).make({
  init: ($) => ({
    storyId: $.props.storyId,
    dismissBlocked: false,
  }),
  update: {
    SwitchStory: ($, { storyId }) => $.evolve({ storyId }),
    ReaderEvent: ($, { event }) =>
      event._tag === "DismissGuardChanged"
        ? $.evolve({ dismissBlocked: event.blocked })
        : $,
  },
  view: (h, model) =>
    h.view.prop("testID", "reader-host").children(
      GuestReaderScreen(h, {
        key: "guest-reader",
        props: { storyId: model.storyId, canGoBack: true },
        onEmit: (event) => ReaderHostMessage.ReaderEvent({ event }),
      }),
    ),
});

describe("GuestReaderScreen (Scene)", () => {
  it.effect(
    "drives load retry, block framing, UTF-16 marks, stale-event fencing, and dismissal guards through the rendered view",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const ferryDoc: GuestStoryDocument = Struct.assign(
          harness.ferryDocument,
          {
            paragraphs: [...harness.ferryDocument.paragraphs, "Green"],
            looks: {
              ...harness.ferryDocument.looks,
              "7": {
                block: {
                  _tag: "cell" as const,
                  row: 0,
                  column: 1,
                  header: true,
                },
                spans: [],
                before: [],
                after: [],
              },
            },
          },
        );

        const scene = yield* Scene.make(GuestReaderScreen, {
          storyId: FERRY_GUEST_ID,
          canGoBack: true,
        });

        // Initial load -> corrupt failure -> retry -> recovers cleanly.
        scene
          .expect(Locator.testId("guest-reader-status"))
          .toHaveText("Opening article…")
          .expectExact(
            LoadGuestDocument.make({
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              reload: false,
            }),
          )
          .resolve(
            LoadGuestDocument,
            GuestReaderLoadResult.DocumentLoadFailed({
              attemptId: 1,
              storyId: FERRY_GUEST_ID,
              reason: "corrupt",
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("guest-reader-error-title"))
          .toHaveText("This article didn’t open")
          .fire(Locator.testId("guest-reader-retry"), "activate", {})
          .expectExact(
            LoadGuestDocument.make({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              reload: true,
            }),
          )
          .expect(Locator.testId("guest-reader-retrying-indicator"))
          .toExist();

        // Retry button is disabled while reload is in flight.
        expect(() =>
          scene.fire(Locator.testId("guest-reader-retry"), "activate", {}),
        ).toThrow(/nothing handles "activate"/);

        scene
          .resolve(
            LoadGuestDocument,
            GuestReaderLoadResult.DocumentLoaded({
              attemptId: 2,
              storyId: FERRY_GUEST_ID,
              document: Redacted.make(ferryDoc),
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn")
          .expect(Locator.testId("guest-reader-source"))
          .toHaveText("Synthetic Fixture Author")
          .expect(Locator.testId("guest-reader-block-heading-0"))
          .toExist()
          .expect(Locator.testId("guest-reader-block-item-1"))
          .toExist()
          .expect(Locator.testId("guest-reader-item-marker-1"))
          .toHaveText("3.")
          .expect(Locator.testId("guest-reader-block-quote-2"))
          .toExist()
          .expect(Locator.testId("guest-reader-block-code-4"))
          .toExist()
          .expect(Locator.testId("guest-reader-block-caption-5"))
          .toExist()
          .expect(Locator.testId("guest-reader-table-row-6"))
          .toExist();

        // ParagraphView receives UTF-16 marks, multi-paragraph pieces, spans, and wash.
        const p0 = scene.get(Locator.testId("guest-reader-paragraph-0"));
        expect(p0.props?.wash).toBe(true);
        expect(p0.props?.textVersion).toBe(1);
        expect(p0.props?.marks).toEqual([
          { start: 9, length: 14, kind: "highlight", color: "green" },
        ]);
        expect(p0.props?.spans).toEqual([
          {
            start: 9,
            length: 14,
            bold: true,
            italic: false,
            code: false,
            struck: false,
            raised: false,
            lowered: false,
          },
          {
            start: 28,
            length: 4,
            bold: false,
            italic: true,
            code: true,
            struck: true,
            raised: true,
            lowered: true,
            link: "https://example.com/wait",
          },
        ]);

        const p1 = scene.get(Locator.testId("guest-reader-paragraph-1"));
        expect(p1.props?.marks).toEqual([
          { start: 0, length: 6, kind: "highlight", color: "green" },
          { start: 11, length: 3, kind: "underline", color: "graphite" },
        ]);

        // Stale textVersion, split UTF-16 surrogate pair, and unsafe URL are dropped at ParagraphView boundary.
        scene
          .fire(Locator.testId("guest-reader-paragraph-0"), "openMargin", {
            version: PARAGRAPH_EVENT_VERSION,
            storyId: FERRY_GUEST_ID,
            textVersion: 99,
            paragraphIndex: 0,
          })
          .expectIgnored()
          .fire(
            Locator.testId("guest-reader-paragraph-0"),
            "selectionChanged",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 0,
              start: 15,
              length: 1,
            },
          )
          .expectIgnored()
          .fire(Locator.testId("guest-reader-paragraph-0"), "linkActivated", {
            version: PARAGRAPH_EVENT_VERSION,
            storyId: FERRY_GUEST_ID,
            textVersion: 1,
            paragraphIndex: 0,
            url: "javascript:alert(1)",
          })
          .expectIgnored();

        // Valid UTF-16 selection around astral emoji shows selection bar; opening margin mounts editor.
        scene
          .fire(
            Locator.testId("guest-reader-paragraph-0"),
            "selectionChanged",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 0,
              start: 9,
              length: 14,
            },
          )
          .expect(Locator.testId("guest-reader-selection-excerpt"))
          .toHaveText("clear 👋 water")
          .fire(
            Locator.testId("guest-reader-selection-open-margin"),
            "activate",
            {},
          )
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();

        expect(
          scene.get(Locator.testId("guest-reader-margin-modal")).props
            ?.allowSwipeDismissal,
        ).toBe(true);

        // Editor reports blocked dismiss guard -> swipe dismissal disables and Back/requestClose stay blocked.
        scene
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              blocked: true,
            }),
          )
          .emitted(
            GuestReaderEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              blocked: true,
            }),
          );

        expect(
          scene.get(Locator.testId("guest-reader-margin-modal")).props
            ?.allowSwipeDismissal,
        ).toBe(false);

        scene
          .fire(Locator.testId("guest-reader-back"), "activate", {})
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("guest-reader-guard-notice"))
          .toExist()
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist()
          .fire(Locator.testId("guest-reader-margin-modal"), "requestClose", {})
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();

        // Target switch while blocked updates target without remounting; TargetSwitchCancelled restores only matching target.
        scene
          .fire(Locator.testId("guest-reader-paragraph-1"), "openMargin", {
            version: PARAGRAPH_EVENT_VERSION,
            storyId: FERRY_GUEST_ID,
            textVersion: 1,
            paragraphIndex: 1,
          })
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.TargetSwitchCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 2 },
            }),
          )
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.TargetSwitchCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              rejectedTarget: { storyId: FERRY_GUEST_ID, paragraphIndex: 1 },
            }),
          );

        // Saved emits NoteSaved and refreshes the open document; Closed unmounts modal and unblocks Back.
        const updatedDoc: GuestStoryDocument = Struct.assign(ferryDoc, {
          generation: StoryGeneration.make(2),
          notes: { ...ferryDoc.notes, "0": "Updated p0 note" },
        });
        scene
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .emitted(
            GuestReaderEvents.NoteSaved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              revision: StoreRevision.make(2),
              generation: StoryGeneration.make(2),
            }),
          )
          .expectExact(
            LoadGuestDocument.make({
              attemptId: 3,
              storyId: FERRY_GUEST_ID,
              reload: false,
            }),
          )
          .resolve(
            LoadGuestDocument,
            GuestReaderLoadResult.DocumentLoaded({
              attemptId: 3,
              storyId: FERRY_GUEST_ID,
              document: Redacted.make(updatedDoc),
            }),
          )
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.Closed({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
              outcome: "saved",
            }),
          )
          .emitted(
            GuestReaderEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              blocked: false,
            }),
          )
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toBeAbsent()
          .expect(Locator.testId("guest-reader-margin-preview-0"))
          .toHaveText("Updated p0 note")
          .fire(Locator.testId("guest-reader-back"), "activate", {})
          .emitted(
            GuestReaderEvents.BackRequested({ storyId: FERRY_GUEST_ID }),
          );
      }).pipe(Effect.scoped),
  );
});

describe("GuestReaderScreen (Integrated Play)", () => {
  it.effect(
    "isolates account stories, handles empty stories, and virtualizes long articles",
    () =>
      Effect.gen(function* () {
        const longStory = yield* decodeStory(
          JSON.stringify({
            id: LONG_GUEST_ID,
            title: "Long Synthetic Essay",
            paragraphs: Array.from(
              { length: 120 },
              (_, i) => `Synthetic paragraph number ${i + 1}.`,
            ),
            looks: {},
            position: 0,
            audioPosition: 0,
            finished: false,
            favorite: false,
            marks: [],
            notes: {},
            summary: "",
          }),
        );
        const harness = yield* makeSyntheticHarness([longStory]);

        // Account story is never opened in guest reader.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: ACCOUNT_STORY_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-error-title"))
            .toHaveText("Article unavailable");
          expect(play.root.text()).not.toContain(
            "Hidden Account Twin Candidate",
          );
          expect(play.root.text()).not.toContain("First verse.");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));

        // Minimal guest story renders empty-body copy cleanly.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: MINIMAL_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("Minimal Guest");
          yield* play
            .expect(Locator.testId("guest-reader-empty-body"))
            .toHaveText(
              "This article has no readable paragraphs on this device.",
            );
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));

        // Long 120-paragraph guest story mounts only the initial virtualized window.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: LONG_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("Long Synthetic Essay");
          yield* play
            .expect(Locator.testId("guest-reader-paragraph-0"))
            .toExist();
          expect(
            play.root.query(Locator.testId("guest-reader-paragraph-119")),
          ).toBeUndefined();
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves dirty draft through disk_full, blocks back and sheet dismissal, retries truthfully, and persists across reopen",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();

        // Session 1: open Ferry, open margin note via ParagraphView openMargin, fail save, verify guards, retry, close.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-1"))
            .toHaveText("Second lowercase tea after astral clef");

          yield* play.fire(
            Locator.testId("guest-reader-paragraph-1"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 1,
            },
          );
          yield* play.expect(Locator.testId("margin-note-input")).toExist();
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");

          // Edit draft -> dismissal guard blocks swipe dismissal and Back.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved after disk space cleared",
          });
          expect(
            play.root.get(Locator.testId("guest-reader-margin-modal")).props
              ?.allowSwipeDismissal,
          ).toBe(false);
          expect(play.root.emitted).toContainEqual(
            GuestReaderEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              blocked: true,
            }),
          );

          // Fail commit with disk_full: draft stays intact, Back and requestClose do NOT drop draft.
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(
              "Your device storage is full. Your note wasn't saved, and your text is still here.",
            );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved after disk space cleared");

          yield* play.fire(Locator.testId("guest-reader-back"), "activate", {});
          yield* play.fire(
            Locator.testId("guest-reader-margin-modal"),
            "requestClose",
            {},
          );
          expect(
            play.root.emitted.some((e) => e._tag === "BackRequested"),
          ).toBe(false);
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved after disk space cleared");

          // Recover disk space -> Retry saves durably and updates reader preview.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          expect(
            play.root.get(Locator.testId("guest-reader-margin-modal")).props
              ?.allowSwipeDismissal,
          ).toBe(true);
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-1"))
            .toHaveText("Saved after disk space cleared");

          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();
          yield* play.fire(Locator.testId("guest-reader-back"), "activate", {});
          expect(play.root.emitted).toContainEqual(
            GuestReaderEvents.BackRequested({ storyId: FERRY_GUEST_ID }),
          );
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));

        // Session 2: fresh ReadingLibraryLive + GuestReaderScreen over same persistence proves durable reopen.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-1"))
            .toHaveText("Saved after disk space cleared");

          yield* play.fire(
            Locator.testId("guest-reader-margin-indicator-1"),
            "press",
            { x: 0, y: 0 },
          );
          yield* play.expect(Locator.testId("margin-note-input")).toExist();
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved after disk space cleared");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never drops dirty drafts when switching paragraphs or switching stories",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();

        yield* Effect.gen(function* () {
          const play = yield* Play.make(ReaderHost, {
            storyId: FERRY_GUEST_ID,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");

          // Open paragraph 1, make dirty, then trigger paragraph switch to paragraph 2 -> p1 saves before p2 opens.
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-1"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 1,
            },
          );
          yield* play.expect(Locator.testId("margin-note-input")).toExist();
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Flushed before switching to p2",
          });
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-2"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 2,
            },
          );
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-1"))
            .toHaveText("Flushed before switching to p2");
          yield* play
            .expect(Locator.testId("margin-note-passage"))
            .toHaveText("a b a b");

          // Now dirty paragraph 2 while disk_full -> attempt paragraph switch to p0, choose Keep writing (TargetSwitchCancelled).
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Must survive story switch",
          });
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play.expect(Locator.testId("margin-note-retry")).toExist();
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-0"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 2,
              paragraphIndex: 0,
            },
          );
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(
              "Your note hasn't been saved. Switch paragraphs without saving your changes?",
            );
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Must survive story switch");

          // Host attempts to switch storyId prop to MINIMAL_GUEST_ID while p2 draft is blocked.
          play.root.send(
            ReaderHostMessage.SwitchStory({ storyId: MINIMAL_GUEST_ID }),
          );
          yield* TestHost.settle;

          // Ferry stays active and MarginNoteEditor stays mounted with p2's dirty draft intact!
          expect(play.root.model()?.dismissBlocked).toBe(true);
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Must survive story switch");

          // Clear failure -> Retry saves p2 -> Close completes the deferred story switch to Minimal Guest.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          expect(play.root.model()?.dismissBlocked).toBe(false);
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("Minimal Guest");
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();

          // Switch back to Ferry -> verify p2's saved note persisted durably alongside p1's note.
          play.root.send(
            ReaderHostMessage.SwitchStory({ storyId: FERRY_GUEST_ID }),
          );
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-1"))
            .toHaveText("Flushed before switching to p2");
          yield* play
            .expect(Locator.testId("guest-reader-margin-preview-2"))
            .toHaveText("Must survive story switch");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "fails closed on corrupt reload and recovers cleanly on Try again",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        harness.setReadFailure("corrupt");

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-error-title"))
            .toHaveText("This article didn’t open");
          expect(
            play.root.query(Locator.testId("guest-reader-empty-body")),
          ).toBeUndefined();

          harness.setReadFailure(undefined);
          yield* play.fire(
            Locator.testId("guest-reader-retry"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.live(
    "keeps reading text, notes, links, and story IDs out of logs and sanitized OTLP traces",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const secretNote = "private-margin-note-sentinel-9812";
        const secretCorrupt = "private-corrupt-payload-sentinel-4421";
        const deliveries: Array<{
          readonly url: string;
          readonly body: string;
        }> = [];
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

        let serializedUiLogs = "";

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");

          // Exercise selection, link activation, and margin note save.
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-0"),
            "selectionChanged",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 0,
              start: 9,
              length: 14,
            },
          );
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-0"),
            "linkActivated",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 0,
              url: "https://example.com/wait",
            },
          );
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-0"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 1,
              paragraphIndex: 0,
            },
          );
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: secretNote,
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});

          serializedUiLogs = JSON.stringify({
            playLog: play.root.log(),
            deviceLog: device.log(),
          });

          const flusher = yield* OtlpExporter.Flusher;
          yield* flusher.flush;
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              harness.makeRuntimeLayer(),
              localTelemetry.pipe(
                Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
              ),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        );

        // Exercise a fresh corrupt load through the OTLP sanitizer as well.
        harness.setRows([
          {
            id: FERRY_GUEST_ID,
            rank: 1,
            body: new TextEncoder().encode(`{"title":"${secretCorrupt}"`),
          },
        ]);
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-error-title"))
            .toHaveText("This article didn’t open");
          const flusher = yield* OtlpExporter.Flusher;
          yield* flusher.flush;
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              harness.makeRuntimeLayer(),
              localTelemetry.pipe(
                Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
              ),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        );

        // UI/device logs must never contain titles, authors, passages, links, or note text.
        expect(serializedUiLogs).not.toContain("The Ferry at Dawn");
        expect(serializedUiLogs).not.toContain("Synthetic Fixture Author");
        expect(serializedUiLogs).not.toContain("clear 👋 water");
        expect(serializedUiLogs).not.toContain("https://example.com/wait");
        expect(serializedUiLogs).not.toContain(secretNote);
        expect(serializedUiLogs).not.toContain("Hidden Account Twin Candidate");

        const tracePayloads = deliveries.filter((entry) =>
          entry.url.endsWith("/v1/traces"),
        );
        expect(tracePayloads.length).toBeGreaterThan(0);

        const joined = deliveries.map((entry) => entry.body).join("\n");
        expect(joined).not.toContain("The Ferry at Dawn");
        expect(joined).not.toContain("Synthetic Fixture Author");
        expect(joined).not.toContain("clear 👋 water");
        expect(joined).not.toContain("https://example.com/wait");
        expect(joined).not.toContain(secretNote);
        expect(joined).not.toContain(secretCorrupt);
        expect(joined).not.toContain(FERRY_GUEST_ID);
        expect(joined).not.toContain("Hidden Account Twin Candidate");
      }).pipe(Effect.scoped),
  );
});
