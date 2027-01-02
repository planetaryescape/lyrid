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
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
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
import { NonNegativeInt, StoryId } from "../src/story/SwiftPrimitives";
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
  BlockedNavigation: { destination: Schema.String },
  ReaderEvent: { event: GuestReaderEvents },
});

const ReaderHost = Native.component({
  name: "GuestReaderRouteHost",
  props: Schema.Struct({ storyId: StoryId }),
  model: Schema.Struct({
    storyId: StoryId,
    closeRequestId: NonNegativeInt,
    dismissBlocked: Schema.Boolean,
    pendingNavigation: Schema.NullOr(Schema.String),
    replayedNavigations: Schema.Array(Schema.String),
  }),
  message: ReaderHostMessage,
  restore: false,
}).make({
  init: ($) => ({
    storyId: $.props.storyId,
    closeRequestId: 0,
    dismissBlocked: false,
    pendingNavigation: null,
    replayedNavigations: [],
  }),
  update: {
    SwitchStory: ($, { storyId }) => $.evolve({ storyId }),
    BlockedNavigation: ($, { destination }) =>
      $.evolve({
        closeRequestId: $.model.closeRequestId + 1,
        pendingNavigation: destination,
      }),
    ReaderEvent: ($, { event }) =>
      GuestReaderEvents.match(event, {
        DismissGuardChanged: ({ blocked }) => {
          if (!blocked && $.model.pendingNavigation !== null) {
            return $.evolve({
              dismissBlocked: false,
              pendingNavigation: null,
              replayedNavigations: [
                ...$.model.replayedNavigations,
                $.model.pendingNavigation,
              ],
            });
          }
          return $.evolve({ dismissBlocked: blocked });
        },
        CloseCancelled: () =>
          $.evolve({
            storyId: event.storyId,
            pendingNavigation: null,
          }),
        BackRequested: () => $,
        NoteSaved: () => $,
        LinkActivated: () => $,
      }),
  },
  view: (h, model) =>
    h.view.prop("testID", "reader-host").children(
      GuestReaderScreen(h, {
        key: "guest-reader",
        props:
          model.closeRequestId > 0
            ? {
                storyId: model.storyId,
                canGoBack: true,
                closeRequestId: model.closeRequestId,
              }
            : { storyId: model.storyId, canGoBack: true },
        onEmit: (event) => ReaderHostMessage.ReaderEvent({ event }),
      }),
    ),
});

describe("GuestReaderScreen (Scene)", () => {
  it.effect(
    "drives retry, the default theme, block framing, UTF-16 marks, stale fencing, clean-editor remount, and CloseCancelled guards",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const ferryDoc: GuestStoryDocument = Struct.assign(
          harness.ferryDocument,
          {
            paragraphs: [...harness.ferryDocument.paragraphs, "Green"],
            notes: { ...harness.ferryDocument.notes, "0": "" },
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
          .toHaveText("This article didn’t open");

        // Header and recovery buttons carry explicit dark ink tint for iOS Dark Mode legibility on paper.
        expect(
          scene.get(Locator.testId("guest-reader-back")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("guest-reader-retry")).props?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("guest-reader-error-back")).props?.tintColor,
        ).toBe("#252b22");

        scene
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
          // Empty note entry on paragraph 0 is not counted in the header.
          .expect(Locator.testId("guest-reader-note-count"))
          .toHaveText("1 margin note")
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

        // The default "auto" theme follows the device, with the reader page colored to match.
        const p0 = scene.get(Locator.testId("guest-reader-paragraph-0"));
        expect(p0.props?.theme).toBe("auto");

        // Code blocks keep horizontal scrolling with a finite nonzero width on native ParagraphView.
        const codeBlock = scene.get(
          Locator.testId("guest-reader-block-code-4"),
        );
        expect(codeBlock.tag).toBe("scroll");
        expect(codeBlock.props).toMatchObject({
          horizontal: true,
          showsHorizontalScrollIndicator: false,
          contentContainerStyle: { flexGrow: 1 },
        });
        const p4 = scene.get(Locator.testId("guest-reader-paragraph-4"));
        expect(p4.props).toMatchObject({
          testID: "guest-reader-paragraph-4",
          theme: "auto",
          text: "if x {\n  y\n}",
          block: { kind: "code" },
          selectable: true,
          accessibilityHint: "Double-tap to open margin note",
          width: 280,
        });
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

        // Opening margin immediately activates host DismissGuardChanged and keeps Modal allowSwipeDismissal false.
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
          .toHaveText("clear 👋 water");

        expect(
          scene.get(Locator.testId("guest-reader-selection-open-margin")).props
            ?.tintColor,
        ).toBe("#252b22");
        expect(
          scene.get(Locator.testId("guest-reader-selection-clear")).props
            ?.tintColor,
        ).toBe("#252b22");

        scene
          .fire(
            Locator.testId("guest-reader-selection-open-margin"),
            "activate",
            {},
          )
          .emitted(
            GuestReaderEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              blocked: true,
            }),
          )
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();

        expect(
          scene.get(Locator.testId("guest-reader-margin-modal")).props
            ?.allowSwipeDismissal,
        ).toBe(false);

        // Even while clean, Back and requestClose do NOT unmount early; CloseCancelled clears pending Back.
        scene
          .fire(Locator.testId("guest-reader-back"), "activate", {})
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist()
          .fire(Locator.testId("guest-reader-margin-modal"), "requestClose", {})
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist()
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.CloseCancelled({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 0,
            }),
          )
          .emitted(
            GuestReaderEvents.CloseCancelled({ storyId: FERRY_GUEST_ID }),
          );

        // Stale editor Closed and Saved events for another paragraph are ignored.
        scene
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.Closed({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 5,
              outcome: "clean",
            }),
          )
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist()
          .childEmit(
            MarginNoteEditor,
            "margin-editor-1",
            MarginNoteEvents.Saved({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 5,
              revision: StoreRevision.make(9),
              generation: StoryGeneration.make(9),
            }),
          );
        expect(scene.current.emitted).toEqual([]);

        // Target switch while open updates target without remounting; TargetSwitchCancelled restores only matching target.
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

        // Saved from the editor refreshes the reader without remounting margin-editor-1.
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
          .expect(Locator.testId("guest-reader-margin-indicator-0"))
          .toHaveText(/Updated p0 note/)
          .expect(Locator.testId("guest-reader-note-count"))
          .toHaveText("2 margin notes")
          .fire(Locator.testId("guest-reader-back"), "activate", {})
          .emitted(
            GuestReaderEvents.BackRequested({ storyId: FERRY_GUEST_ID }),
          );

        // Covered reader drops subscriptions, preserves a dirty editor, and refreshes on return.
        scene
          .fire(Locator.testId("guest-reader-paragraph-3"), "openMargin", {
            version: 1,
            storyId: FERRY_GUEST_ID,
            textVersion: 2,
            paragraphIndex: 3,
          })
          .expectNone()
          .emitted(
            GuestReaderEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              blocked: true,
            }),
          )
          .childEmit(
            MarginNoteEditor,
            "margin-editor-2",
            MarginNoteEvents.DismissGuardChanged({
              storyId: FERRY_GUEST_ID,
              paragraphIndex: 3,
              blocked: true,
            }),
          )
          .expectNone()
          .props({
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
            active: false,
          })
          .expectNone();
        expect(scene.subscriptions).toEqual([]);
        scene.expect(Locator.testId("guest-reader-margin-modal")).toExist();

        const longCodeLine =
          "const veryLongFunctionCall = computeHorizontalScrollLayoutWidth(firstArg, secondArg, thirdArg, fourthArg);";
        const longCodeDoc: GuestStoryDocument = Struct.assign(updatedDoc, {
          generation: StoryGeneration.make(4),
          paragraphs: [
            ...updatedDoc.paragraphs.slice(0, 4),
            longCodeLine,
            ...updatedDoc.paragraphs.slice(5),
          ],
        });
        scene
          .props({
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
            active: true,
          })
          .expectExact(LoadGuestDocument)
          .resolve(
            LoadGuestDocument,
            GuestReaderLoadResult.DocumentLoaded({
              attemptId: 4,
              storyId: FERRY_GUEST_ID,
              document: Redacted.make(longCodeDoc),
            }),
          )
          .expectNone()
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();
        const wideCodeWidth = Number(
          scene.get(Locator.testId("guest-reader-paragraph-4")).props?.width,
        );
        expect(wideCodeWidth).toBeGreaterThan(280);
        expect(wideCodeWidth).toBeLessThanOrEqual(4096);
      }).pipe(Effect.scoped),
  );
});

describe("GuestReaderScreen (Integrated Play)", () => {
  it.effect(
    "isolates account stories, handles empty stories, and virtualizes long articles with the default theme",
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

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: LONG_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("Long Synthetic Essay");
          expect(
            play.root.get(Locator.testId("guest-reader-paragraph-0")).props
              ?.theme,
          ).toBe("auto");
          expect(
            play.root.query(Locator.testId("guest-reader-paragraph-119")),
          ).toBeUndefined();
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a rejected note draft without reporting a save or changing committed state",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          const before = yield* library.list;
          const document = yield* library.open(FERRY_GUEST_ID);
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");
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
          const draft = "Unsaved synthetic note café 日本 👋";
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: draft,
          });
          harness.setCommitFailure("corrupt");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(
              "Your local library could not be read safely. Your note wasn't saved, and your text is still here.",
            );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe(draft);
          expect(yield* library.list).toEqual(before);
          expect(yield* library.open(FERRY_GUEST_ID)).toEqual(document);
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Smaller retry",
          });
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          expect((yield* library.open(FERRY_GUEST_ID)).notes["1"]).toBe(
            "Smaller retry",
          );
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "routes back and modal dismiss through MarginNoteEditor, cancels cleanly, retries truthfully, and persists across reopen",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();

        // Session 1: open via ParagraphView, fail save with disk_full, verify Back & requestClose prompt inside Modal, cancel, retry, reopen.
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
            canGoBack: true,
          });
          yield* play
            .expect(Locator.testId("guest-reader-margin-indicator-1"))
            .toHaveText(/Second lowercase tea after astral clef/);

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
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Second lowercase tea after astral clef");

          // Edit draft and fail commit with disk_full.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Saved after disk space cleared",
          });
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText(
              "Your device storage is full. Your note wasn't saved, and your text is still here.",
            );

          // Back routes through MarginNoteEditor.closeRequestId -> shows inline discard prompt inside Modal!
          yield* play.fire(Locator.testId("guest-reader-back"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(
              "Your note hasn't been saved. Leave without saving your changes?",
            );
          expect(
            play.root.emitted.some((e) => e._tag === "BackRequested"),
          ).toBe(false);

          // Keep writing emits CloseCancelled so a later manual close does NOT replay the cancelled Back.
          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.emitted).toContainEqual(
            GuestReaderEvents.CloseCancelled({ storyId: FERRY_GUEST_ID }),
          );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved after disk space cleared");

          // Recover disk space -> Retry saves durably without remounting or losing "Saved on this device." status.
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          expect(
            play.root.get(Locator.testId("guest-reader-margin-modal")).props
              ?.allowSwipeDismissal,
          ).toBe(false);
          yield* play
            .expect(Locator.testId("guest-reader-margin-indicator-1"))
            .toHaveText(/Saved after disk space cleared/);

          // Modal requestClose while clean still routes through MarginNoteEditor.Closed and stays on article (cancelled Back never replayed).
          yield* play.fire(
            Locator.testId("guest-reader-margin-modal"),
            "requestClose",
            {},
          );
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();
          expect(
            play.root.emitted.some((e) => e._tag === "BackRequested"),
          ).toBe(false);

          // Explicit Back now leaves cleanly.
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
            .expect(Locator.testId("guest-reader-margin-indicator-1"))
            .toHaveText(/Saved after disk space cleared/);

          yield* play.fire(
            Locator.testId("guest-reader-margin-indicator-1"),
            "press",
            { x: 0, y: 0 },
          );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Saved after disk space cleared");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "highlights and restyles under an open draft, and keeps both after reopening",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const paragraph = Locator.testId("guest-reader-paragraph-2");
        const highlight = Locator.testId("margin-note-highlight");
        const input = Locator.testId("margin-note-input");
        const press = {
          locationX: 0,
          locationY: 0,
          pageX: 0,
          pageY: 0,
          timestamp: 0,
        };
        const openMargin = {
          version: PARAGRAPH_EVENT_VERSION,
          storyId: FERRY_GUEST_ID,
          textVersion: 1,
          paragraphIndex: 2,
        };

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
          });
          yield* play.fire(paragraph, "openMargin", openMargin);
          yield* play.fire(input, "input", { value: "Half a thought" });

          harness.setCommitFailure("disk_full");
          yield* play.fire(highlight, "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-highlight-failed"))
            .toExist();
          expect(play.root.get(paragraph).props?.wash).toBe(false);

          harness.setCommitFailure(undefined);
          yield* play.fire(highlight, "activate", {});
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.wash).toBe(true);

          yield* play.fire(
            Locator.testId("guest-reader-appearance"),
            "activate",
            {},
          );
          yield* play.fire(
            Locator.testId("reading-appearance-sepia"),
            "press",
            press,
          );
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.theme).toBe("sepia");
          expect(play.root.get(input).props?.value).toBe("Half a thought");

          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
          });
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props).toMatchObject({
            wash: true,
            theme: "sepia",
          });
          yield* play.fire(
            Locator.testId("guest-reader-margin-indicator-2"),
            "press",
            { x: 0, y: 0 },
          );
          yield* play.fire(highlight, "activate", {});
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.wash).toBe(false);
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "marks, recolours, removes and persists a selected guest passage",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const paragraph = Locator.testId("guest-reader-paragraph-0");
        const selectionPayload = (start: number, length: number) => ({
          version: PARAGRAPH_EVENT_VERSION,
          storyId: FERRY_GUEST_ID,
          textVersion: 1,
          paragraphIndex: 0,
          start,
          length,
        });
        const readMarks = (marks: unknown) =>
          Schema.decodeUnknownSync(
            Schema.Array(
              Schema.Struct({
                start: Schema.Finite,
                length: Schema.Finite,
                kind: Schema.String,
              }),
            ),
          )(marks);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
          });
          yield* TestHost.settle;
          yield* play.fire(
            paragraph,
            "selectionChanged",
            selectionPayload(0, 4),
          );
          yield* play
            .expect(Locator.testId("guest-reader-selection-excerpt"))
            .toHaveText("Boil");
          yield* play.fire(
            Locator.testId("guest-reader-selection-highlight-blue"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("guest-reader-selection-bar"))
            .toBeAbsent();
          expect(play.root.get(paragraph).props?.marks).toEqual(
            expect.arrayContaining([
              { start: 0, length: 4, kind: "highlight", color: "blue" },
            ]),
          );

          yield* play.fire(
            paragraph,
            "selectionChanged",
            selectionPayload(0, 4),
          );
          yield* play
            .expect(Locator.testId("guest-reader-selection-remove-highlight"))
            .toExist();
          yield* play.fire(
            Locator.testId("guest-reader-selection-highlight-yellow"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          const recoloured = play.root.get(paragraph).props?.marks;
          expect(recoloured).toEqual(
            expect.arrayContaining([
              { start: 0, length: 4, kind: "highlight", color: "yellow" },
            ]),
          );
          expect(
            readMarks(recoloured).filter(
              (mark) =>
                mark.start === 0 &&
                mark.length === 4 &&
                mark.kind === "highlight",
            ),
          ).toHaveLength(1);

          yield* play.fire(
            paragraph,
            "selectionChanged",
            selectionPayload(5, 3),
          );
          yield* play.fire(
            Locator.testId("guest-reader-selection-underline-vermilion"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.marks).toEqual(
            expect.arrayContaining([
              { start: 5, length: 3, kind: "underline", color: "vermilion" },
            ]),
          );

          yield* play.fire(
            paragraph,
            "selectionChanged",
            selectionPayload(0, 4),
          );
          yield* play.fire(
            Locator.testId("guest-reader-selection-remove-highlight"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          const removed = play.root.get(paragraph).props?.marks;
          expect(
            readMarks(removed).some(
              (mark) =>
                mark.start === 0 &&
                mark.length === 4 &&
                mark.kind === "highlight",
            ),
          ).toBe(false);
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
          });
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.marks).toEqual(
            expect.arrayContaining([
              { start: 5, length: 3, kind: "underline", color: "vermilion" },
            ]),
          );
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the selected guest passage when a highlight write fails",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();
        const paragraph = Locator.testId("guest-reader-paragraph-0");
        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestReaderScreen, {
            storyId: FERRY_GUEST_ID,
          });
          yield* TestHost.settle;
          yield* play.fire(paragraph, "selectionChanged", {
            version: PARAGRAPH_EVENT_VERSION,
            storyId: FERRY_GUEST_ID,
            textVersion: 1,
            paragraphIndex: 0,
            start: 0,
            length: 4,
          });
          harness.setCommitFailure("disk_full");
          yield* play.fire(
            Locator.testId("guest-reader-selection-highlight-blue"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("guest-reader-selection-problem"))
            .toExist();
          yield* play
            .expect(Locator.testId("guest-reader-selection-bar"))
            .toExist();
          expect(play.root.get(paragraph).props?.marks).not.toEqual(
            expect.arrayContaining([
              { start: 0, length: 4, kind: "highlight", color: "blue" },
            ]),
          );

          harness.setCommitFailure(undefined);
          yield* play.fire(
            Locator.testId("guest-reader-selection-highlight-blue"),
            "activate",
            {},
          );
          yield* TestHost.settle;
          expect(play.root.get(paragraph).props?.marks).toEqual(
            expect.arrayContaining([
              { start: 0, length: 4, kind: "highlight", color: "blue" },
            ]),
          );
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "hands off host closeRequestId and CloseCancelled cleanly for both clean and dirty editors",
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

          // Clean open modal still activates host dismiss guard, and host closeRequestId waits for Closed before replaying navigation.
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
          expect(play.root.model()?.dismissBlocked).toBe(true);

          play.root.send(
            ReaderHostMessage.BlockedNavigation({ destination: "deep-link" }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();
          expect(play.root.model()?.dismissBlocked).toBe(false);
          expect(play.root.model()?.replayedNavigations).toEqual(["deep-link"]);

          // Dirty failed modal -> host closeRequestId prompts discard -> Keep writing cancels without replaying on later manual close.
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
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Unsaved note during host blocked nav",
          });
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          play.root.send(
            ReaderHostMessage.BlockedNavigation({ destination: "back-swipe" }),
          );
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(
              "Your note hasn't been saved. Leave without saving your changes?",
            );

          yield* play.fire(
            Locator.testId("margin-note-keep-editing"),
            "activate",
            {},
          );
          expect(play.root.model()?.pendingNavigation).toBeNull();

          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("margin-note-status"))
            .toHaveText("Saved on this device.");
          yield* play.fire(Locator.testId("margin-note-close"), "activate", {});
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();
          expect(play.root.model()?.replayedNavigations).toEqual(["deep-link"]);
        }).pipe(Effect.provide(harness.makeRuntimeLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never drops dirty drafts when switching paragraphs or stories, and refreshes clean open editors on external updates",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSyntheticHarness();

        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          const play = yield* Play.make(ReaderHost, {
            storyId: FERRY_GUEST_ID,
          });
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");

          // External save while clean editor is open reloads the editor to the new note.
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
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 1,
            expectedGeneration: StoryGeneration.make(1),
            text: "Externally updated note",
          });
          yield* TestHost.settle;
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Externally updated note");

          // Edit p1 (dirty), verify an external update on p0 does NOT remount or drop p1's dirty draft, then switch to p2.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Flushed before switching to p2",
          });
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            expectedGeneration: StoryGeneration.make(2),
            text: "External p0 note while p1 is dirty",
          });
          yield* TestHost.settle;
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Flushed before switching to p2");
          // External p0 save bumped generation 2 -> 3, so p1's switch flush hits stale_commit cleanly; Retry refreshes & saves p1, then opens p2.
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-2"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 3,
              paragraphIndex: 2,
            },
          );
          yield* play.expect(Locator.testId("margin-note-retry")).toExist();
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("guest-reader-margin-indicator-1"))
            .toHaveText(/Flushed before switching to p2/);
          yield* play
            .expect(Locator.testId("margin-note-passage"))
            .toHaveText("a b a b");

          // Dirty p2 while disk_full -> paragraph switch to p0 prompts discard; Keep writing restores p2 via TargetSwitchCancelled.
          yield* play.fire(Locator.testId("margin-note-input"), "input", {
            value: "Must survive story switch",
          });
          harness.setCommitFailure("disk_full");
          yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
          yield* play.fire(
            Locator.testId("guest-reader-paragraph-0"),
            "openMargin",
            {
              version: PARAGRAPH_EVENT_VERSION,
              storyId: FERRY_GUEST_ID,
              textVersion: 4,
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

          // Host attempts story switch while p2 is failed -> editor stays mounted with discard prompt and draft intact!
          play.root.send(
            ReaderHostMessage.SwitchStory({ storyId: MINIMAL_GUEST_ID }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?.dismissBlocked).toBe(true);
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("The Ferry at Dawn");
          yield* play
            .expect(Locator.testId("margin-note-discard-prompt"))
            .toHaveText(
              "Your note hasn't been saved. Leave without saving your changes?",
            );
          expect(
            play.root.get(Locator.testId("margin-note-input")).props?.value,
          ).toBe("Must survive story switch");

          // Recover disk space -> Retry saves p2 and completes the pending story switch on Closed!
          harness.setCommitFailure(undefined);
          yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
          yield* play
            .expect(Locator.testId("guest-reader-title"))
            .toHaveText("Minimal Guest");
          yield* play
            .expect(Locator.testId("guest-reader-margin-modal"))
            .toBeAbsent();
          expect(play.root.model()?.dismissBlocked).toBe(false);

          // Switch back to Ferry -> verify both notes persisted durably.
          play.root.send(
            ReaderHostMessage.SwitchStory({ storyId: FERRY_GUEST_ID }),
          );
          yield* play
            .expect(Locator.testId("guest-reader-margin-indicator-1"))
            .toHaveText(/Flushed before switching to p2/);
          yield* play
            .expect(Locator.testId("guest-reader-margin-indicator-2"))
            .toHaveText(/Must survive story switch/);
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
