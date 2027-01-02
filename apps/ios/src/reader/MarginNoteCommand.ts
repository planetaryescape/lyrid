import { Duration, Effect, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import {
  type LibraryOpenError,
  type SaveNoteError,
  StoryGeneration,
} from "../library/LibraryModels";
import { StoreRevision } from "../library/LibraryPersistence";
import { ReadingLibrary } from "../library/ReadingLibrary";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import { HighlightKind } from "./HighlightPalette";

/** Debounce interval matching the Swift reference `Autosave` modifier (700 ms). */
export const MARGIN_NOTE_AUTOSAVE_DELAY = Duration.millis(700);

/** Safe route and component target carrying only story and paragraph identifiers. */
export const MarginNoteTarget = Schema.Struct({
  storyId: StoryId,
  paragraphIndex: NonNegativeInt,
});
export interface MarginNoteTarget extends Schema.Schema.Type<
  typeof MarginNoteTarget
> {}

/**
 * Props for `MarginNoteEditor`, extending `MarginNoteTarget` with an optional
 * host-initiated close trigger.
 *
 * Increment `closeRequestId` to a positive integer (from omitted or `0`) to ask
 * the editor to flush unsaved changes and close, or show its inline discard
 * confirmation when a save has failed or conflicted. Omitting `closeRequestId`
 * or resetting it to `0` does not request a close.
 */
export const MarginNoteEditorProps = Schema.Struct({
  ...MarginNoteTarget.fields,
  closeRequestId: Schema.optionalKey(NonNegativeInt),
});
export interface MarginNoteEditorProps extends Schema.Schema.Type<
  typeof MarginNoteEditorProps
> {}

/** Closed set of privacy-safe failure reasons surfaced by margin note commands. */
export const MarginNoteFailureReason = Schema.Literals([
  "unavailable",
  "disk_full",
  "corrupt",
  "unsupported_revision",
  "stale_commit",
  "not_found",
  "invalid_anchor",
]);
export type MarginNoteFailureReason = typeof MarginNoteFailureReason.Type;

/**
 * Privacy-safe events emitted upward from `MarginNoteEditor` without note text.
 *
 * Host contract:
 * - While `DismissGuardChanged` reports `blocked: true`, disable interactive
 *   sheet or back-swipe dismissal and avoid abruptly unmounting the editor,
 *   because unmounting interrupts pending debounce timers and pre-commit saves.
 * - To close the editor from host back, deep-link, or modal dismiss events,
 *   increment `closeRequestId` to a positive integer rather than unmounting
 *   early. Clear any pending host navigation if `CloseCancelled` is emitted so
 *   a cancelled exit is never replayed on a later close.
 * - Prefer gating target prop switches on `DismissGuardChanged.blocked === false`
 *   (or remounting with a fresh `key` after `Closed`). When a host does switch
 *   target props while blocked and the user chooses to stay on the current
 *   paragraph (or closes instead), restore the host's selected target on
 *   `TargetSwitchCancelled` when `rejectedTarget` matches the current target.
 * - Dismiss or unmount (and replay any pending navigation) only after receiving
 *   `Closed`.
 * - Use `Saved` to refresh reader margin indicators and story generation
 *   without passing note text through route parameters.
 */
export const MarginNoteEvents = UiSchema.TaggedEnum({
  Saved: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    revision: StoreRevision,
    generation: StoryGeneration,
  },
  DismissGuardChanged: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    blocked: Schema.Boolean,
  },
  TargetSwitchCancelled: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    rejectedTarget: MarginNoteTarget,
  },
  CloseCancelled: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
  },
  Closed: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    outcome: Schema.Literals(["clean", "saved", "discarded"]),
  },
});
export type MarginNoteEvents = typeof MarginNoteEvents.Type;

export const loadMarginNoteResultFields = {
  Loaded: {
    loadAttemptId: NonNegativeInt,
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    generation: StoryGeneration,
    passage: Schema.Redacted(Schema.String),
    note: Schema.Redacted(Schema.String),
    highlighted: Schema.Boolean,
  },
  LoadFailed: {
    loadAttemptId: NonNegativeInt,
    reason: MarginNoteFailureReason,
  },
};

export const LoadMarginNoteResult = UiSchema.TaggedEnum(
  loadMarginNoteResultFields,
);
export type LoadMarginNoteResult = typeof LoadMarginNoteResult.Type;

export const saveMarginNoteResultFields = {
  SaveSucceeded: {
    attemptId: NonNegativeInt,
    revision: StoreRevision,
    generation: StoryGeneration,
  },
  SaveFailed: {
    attemptId: NonNegativeInt,
    reason: MarginNoteFailureReason,
  },
};

export const SaveMarginNoteResult = UiSchema.TaggedEnum(
  saveMarginNoteResultFields,
);
export type SaveMarginNoteResult = typeof SaveMarginNoteResult.Type;

function classifyLibraryError(
  error: LibraryOpenError | SaveNoteError,
): MarginNoteFailureReason {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      "Library.PersistenceError": ({ reason }) => reason,
      "Library.StoryNotFound": () => "not_found" as const,
      "Library.InvalidAnchor": () => "invalid_anchor" as const,
    }),
  );
}

/** Loads a guest paragraph passage, committed note, and edit generation from `ReadingLibrary`. */
export class LoadMarginNote extends Command.Service<LoadMarginNote>()(
  "Library.openMarginNote",
  {
    args: {
      loadAttemptId: NonNegativeInt,
      storyId: StoryId,
      paragraphIndex: NonNegativeInt,
      reload: Schema.Boolean,
    },
    success: LoadMarginNoteResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return ({ loadAttemptId, storyId, paragraphIndex, reload }) => {
        const openDocument = reload
          ? library.reload.pipe(Effect.andThen(library.open(storyId)))
          : library.open(storyId);
        return openDocument.pipe(
          Effect.match({
            onSuccess: (document) => {
              const passage = document.paragraphs[paragraphIndex];
              if (passage === undefined) {
                return LoadMarginNoteResult.LoadFailed({
                  loadAttemptId,
                  reason: "invalid_anchor",
                });
              }
              const note = document.notes[String(paragraphIndex)] ?? "";
              return LoadMarginNoteResult.Loaded({
                loadAttemptId,
                storyId: document.id,
                paragraphIndex,
                generation: document.generation,
                passage: Redacted.make(passage),
                note: Redacted.make(note),
                highlighted: document.marks.has(paragraphIndex),
              });
            },
            onFailure: (error) =>
              LoadMarginNoteResult.LoadFailed({
                loadAttemptId,
                reason: classifyLibraryError(error),
              }),
          }),
        );
      };
    }),
  );
}

/** Durably saves or clears a guest paragraph margin note through `ReadingLibrary.saveNote`. */
export class SaveMarginNote extends Command.Service<SaveMarginNote>()(
  "Library.saveNote",
  {
    args: {
      attemptId: NonNegativeInt,
      storyId: StoryId,
      paragraphIndex: NonNegativeInt,
      expectedGeneration: StoryGeneration,
      text: Schema.Redacted(Schema.String),
    },
    success: SaveMarginNoteResult,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return ({
        attemptId,
        storyId,
        paragraphIndex,
        expectedGeneration,
        text,
      }) =>
        library
          .saveNote({
            storyId,
            paragraphIndex,
            expectedGeneration,
            text: Redacted.value(text),
          })
          .pipe(
            Effect.match({
              onSuccess: ({ revision, generation }) =>
                SaveMarginNoteResult.SaveSucceeded({
                  attemptId,
                  revision,
                  generation,
                }),
              onFailure: (error) =>
                SaveMarginNoteResult.SaveFailed({
                  attemptId,
                  reason: classifyLibraryError(error),
                }),
            }),
          );
    }),
  );
}

export const highlightResultFields = {
  HighlightSaved: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    highlighted: Schema.Boolean,
  },
  HighlightFailed: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
  },
};

const HighlightResult = UiSchema.TaggedEnum(highlightResultFields);

export class SetParagraphHighlight extends Command.Service<SetParagraphHighlight>()(
  "Library.setHighlight",
  {
    args: {
      storyId: StoryId,
      paragraphIndex: NonNegativeInt,
      expectedGeneration: StoryGeneration,
      on: Schema.Boolean,
      kind: Schema.optionalKey(HighlightKind),
      color: Schema.optionalKey(Schema.String),
      start: Schema.optionalKey(NonNegativeInt),
      length: Schema.optionalKey(NonNegativeInt),
    },
    success: HighlightResult,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return (input) =>
        library.setHighlight(input).pipe(
          Effect.match({
            onSuccess: () =>
              HighlightResult.HighlightSaved({
                storyId: input.storyId,
                paragraphIndex: input.paragraphIndex,
                highlighted: input.on,
              }),
            onFailure: () =>
              HighlightResult.HighlightFailed({
                storyId: input.storyId,
                paragraphIndex: input.paragraphIndex,
              }),
          }),
        );
    }),
  );
}

export const marginNoteFailureText: Readonly<
  Record<MarginNoteFailureReason, string>
> = {
  disk_full:
    "Your device storage is full. Your note wasn't saved, and your text is still here.",
  corrupt:
    "Your local library could not be read safely. Your note wasn't saved, and your text is still here.",
  unsupported_revision:
    "This library needs a newer version of Lyrid. Your note wasn't saved, and your text is still here.",
  stale_commit:
    "This article changed on this device before your note saved. Your text is still here.",
  unavailable:
    "Couldn't save your note on this device right now. Your text is still here.",
  not_found:
    "This article is no longer available on this device. Your text is still here.",
  invalid_anchor:
    "This paragraph is no longer available in this article. Your text is still here.",
};

export const marginNoteLoadFailureText: Readonly<
  Record<MarginNoteFailureReason, string>
> = {
  disk_full: "Your device storage is full. Couldn't open this note.",
  corrupt:
    "Your local library could not be read safely. Editing is paused to protect your saved articles.",
  unsupported_revision:
    "This library needs a newer version of Lyrid before notes can be opened.",
  stale_commit: "This article changed while opening your note. Try again.",
  unavailable: "Couldn't open this note on this device right now. Try again.",
  not_found: "This article isn't available in your device library.",
  invalid_anchor: "This paragraph isn't available in this article.",
};
