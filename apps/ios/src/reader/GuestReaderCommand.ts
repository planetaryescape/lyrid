import { Effect, Layer, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { GuestStoryDocument, StoryGeneration } from "../library/LibraryModels";
import {
  LibraryPersistenceFailureReason,
  StoreRevision,
} from "../library/LibraryPersistence";
import { ReadingLibrary } from "../library/ReadingLibrary";
import type { PassageInk } from "../story/StoryParts";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import {
  LoadMarginNote,
  SaveMarginNote,
  SetParagraphHighlight,
} from "./MarginNoteCommand";
import { SafeLinkUrl } from "./ParagraphView";

/** Privacy-safe message shown when a requested guest story is missing or account-scoped. */
export const GUEST_READER_MISSING_TEXT =
  "This article isn’t available on this device.";

/**
 * Privacy-safe events emitted upward from `GuestReaderScreen`.
 *
 * Host contract:
 * - Observe `DismissGuardChanged`: `blocked` is `true` for the full lifetime of
 *   an open margin note sheet (loading, clean, dirty, saving, failed, or
 *   conflicted) and returns to `false` only after `MarginNoteEditor` completes
 *   its `Closed` lifecycle. While `blocked === true`, subscribe `Router.blocked`,
 *   disable host interactive swipe-back, and request closure by incrementing
 *   `GuestReaderScreenProps.closeRequestId` instead of unmounting early.
 * - Observe `CloseCancelled`: clear any pending host navigation or `Router.Retry`
 *   token so a cancelled exit is never replayed on a later manual close.
 * - Handle `BackRequested` by popping or navigating back to the guest library.
 * - Handle `NoteSaved` when the host tracks summary indicators outside
 *   `ReadingLibrary.changes`.
 * - Handle `LinkActivated` with the redacted, validated `SafeLinkUrl`.
 */
export const GuestReaderEvents = UiSchema.TaggedEnum({
  BackRequested: { storyId: StoryId },
  DismissGuardChanged: { storyId: StoryId, blocked: Schema.Boolean },
  CloseCancelled: { storyId: StoryId },
  NoteSaved: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    revision: StoreRevision,
    generation: StoryGeneration,
  },
  LinkActivated: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    url: Schema.Redacted(SafeLinkUrl),
  },
});
export type GuestReaderEvents = typeof GuestReaderEvents.Type;

/** Shared tagged fields for `LoadGuestDocument` command results and screen messages. */
export const guestReaderLoadResultFields = {
  DocumentLoaded: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
    document: Schema.Redacted(GuestStoryDocument),
  },
  DocumentMissing: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
  },
  DocumentLoadFailed: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
    reason: LibraryPersistenceFailureReason,
  },
};

/** Result union returned by `LoadGuestDocument`. */
export const GuestReaderLoadResult = UiSchema.TaggedEnum(
  guestReaderLoadResultFields,
);
export type GuestReaderLoadResult = typeof GuestReaderLoadResult.Type;

/** Loads or reloads a single guest story document through `ReadingLibrary`. */
export class LoadGuestDocument extends Command.Service<LoadGuestDocument>()(
  "Library.openGuestDocument",
  {
    args: {
      attemptId: NonNegativeInt,
      storyId: StoryId,
      reload: Schema.Boolean,
    },
    success: GuestReaderLoadResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return ({ attemptId, storyId, reload }) => {
        const openDocument = reload
          ? library.reload.pipe(Effect.andThen(library.open(storyId)))
          : library.open(storyId);
        return openDocument.pipe(
          Effect.match({
            onSuccess: (document) =>
              GuestReaderLoadResult.DocumentLoaded({
                attemptId,
                storyId: document.id,
                document: Redacted.make(document),
              }),
            onFailure: (error) =>
              Match.value(error).pipe(
                Match.tagsExhaustive({
                  "Library.StoryNotFound": () =>
                    GuestReaderLoadResult.DocumentMissing({
                      attemptId,
                      storyId,
                    }),
                  "Library.PersistenceError": ({ reason }) =>
                    GuestReaderLoadResult.DocumentLoadFailed({
                      attemptId,
                      storyId,
                      reason,
                    }),
                }),
              ),
          }),
        );
      };
    }),
  );
}

/** Live guest reader and margin-note command layer composed over `ReadingLibrary`. */
export const GuestReaderCommandsLive: Layer.Layer<
  LoadGuestDocument | LoadMarginNote | SaveMarginNote | SetParagraphHighlight,
  never,
  ReadingLibrary
> = Layer.mergeAll(
  LoadGuestDocument.layer,
  LoadMarginNote.layer,
  SaveMarginNote.layer,
  SetParagraphHighlight.layer,
);

/**
 * Groups consecutive table-cell paragraphs sharing the same row index into
 * horizontal rows while keeping every non-cell paragraph in its own row,
 * matching Swift `LineLook.rows(_:count:)`.
 */
export function groupParagraphRows(
  looks: GuestStoryDocument["looks"],
  count: number,
): ReadonlyArray<ReadonlyArray<number>> {
  if (count <= 0) return [];
  if (looks === undefined || Object.keys(looks).length === 0) {
    return Array.from({ length: count }, (_, index) => [index]);
  }
  const rows: Array<Array<number>> = [];
  let currentCellRow: number | undefined;
  for (let index = 0; index < count; index += 1) {
    const block = looks[String(index)]?.block;
    if (block?._tag === "cell") {
      const last = rows[rows.length - 1];
      if (block.row === currentCellRow && last !== undefined) {
        last.push(index);
      } else {
        rows.push([index]);
      }
      currentCellRow = block.row;
    } else {
      rows.push([index]);
      currentCellRow = undefined;
    }
  }
  return rows;
}

/**
 * Indexes `PassageInk` marks by target paragraph index so each `ParagraphView`
 * receives only marks applicable to its paragraph, including multi-paragraph `pieces`.
 */
export function marksByParagraph(
  ink: GuestStoryDocument["ink"],
): ReadonlyMap<number, ReadonlyArray<PassageInk>> {
  const byParagraph = new Map<number, Array<PassageInk>>();
  if (ink === undefined || ink.size === 0) {
    return byParagraph;
  }
  const add = (paragraphIndex: number, mark: PassageInk) => {
    const existing = byParagraph.get(paragraphIndex);
    if (existing !== undefined) {
      existing.push(mark);
    } else {
      byParagraph.set(paragraphIndex, [mark]);
    }
  };
  for (const mark of ink.values()) {
    if (mark.pieces !== undefined) {
      const seen = new Set<number>();
      for (const piece of mark.pieces) {
        if (!seen.has(piece.paragraph)) {
          seen.add(piece.paragraph);
          add(piece.paragraph, mark);
        }
      }
    } else {
      add(mark.paragraph, mark);
    }
  }
  return byParagraph;
}

/** Matches Swift `Story.source`: non-blank original author, stripped URL host, or device fallback. */
export function documentSourceLabel(document: GuestStoryDocument): string {
  const author = document.author;
  if (author !== undefined && author.trim().length > 0) {
    return author;
  }
  if (document.url !== undefined) {
    try {
      const hostname = new URL(document.url).hostname.replace(/^www\./i, "");
      if (hostname.length > 0) {
        return hostname;
      }
    } catch {
      // Relative or non-hierarchical URLs fall back to the device label.
    }
  }
  return "On my device";
}

/** Privacy-safe recovery copy mapped from `LibraryPersistenceFailureReason`. */
export const guestReaderFailureText: Readonly<
  Record<LibraryPersistenceFailureReason, string>
> = {
  unavailable:
    "Lyrid couldn’t open this article right now. Your saved files are still on this device. Try again.",
  disk_full:
    "This device is out of storage space. Free up space and try again to open this article.",
  corrupt:
    "Lyrid couldn’t open this article because the local library data couldn’t be read. Your saved files are still on this device.",
  unsupported_revision:
    "A newer version of Lyrid saved this article. Update Lyrid in the App Store to open it.",
  stale_commit:
    "This article changed on this device while loading. Try again to refresh it.",
};
