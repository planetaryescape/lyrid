import { Effect, Layer, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { GuestStorySummary } from "../library/LibraryModels";
import {
  LibraryPersistenceFailureReason,
  StoreRevision,
} from "../library/LibraryPersistence";
import { ReadingLibrary } from "../library/ReadingLibrary";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";

/** Guest shelves backed by `GuestStorySummary` fields, matching Swift Desk order. */
export const GuestLibraryShelf = Schema.Literals([
  "unread",
  "loved",
  "finished",
]);
export type GuestLibraryShelf = typeof GuestLibraryShelf.Type;

export const GUEST_LIBRARY_SHELVES: ReadonlyArray<{
  readonly id: GuestLibraryShelf;
  readonly label: string;
}> = [
  { id: "unread", label: "Up next" },
  { id: "loved", label: "Loved" },
  { id: "finished", label: "Finished" },
];

/** Privacy-safe selection handoff events emitted by `GuestLibraryScreen`. */
export const GuestLibraryEvents = UiSchema.TaggedEnum({
  StorySelected: { storyId: StoryId },
});
export type GuestLibraryEvents = typeof GuestLibraryEvents.Type;

export const guestLibraryLoadResultFields = {
  Loaded: {
    attemptId: NonNegativeInt,
    revision: StoreRevision,
    stories: Schema.Redacted(Schema.Array(GuestStorySummary)),
  },
  LoadFailed: {
    attemptId: NonNegativeInt,
    reason: LibraryPersistenceFailureReason,
  },
};

export const GuestLibraryLoadResult = UiSchema.TaggedEnum(
  guestLibraryLoadResultFields,
);

export const guestStoryOpenResultFields = {
  StoryOpened: { attemptId: NonNegativeInt, storyId: StoryId },
  StoryMissing: { attemptId: NonNegativeInt, storyId: StoryId },
  OpenFailed: {
    attemptId: NonNegativeInt,
    storyId: StoryId,
    reason: LibraryPersistenceFailureReason,
  },
};

export const GuestStoryOpenResult = UiSchema.TaggedEnum(
  guestStoryOpenResultFields,
);

/** Case-insensitive comparison matching Swift UUID identity semantics. */
export function sameStoryId(left: StoryId, right: StoryId): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Loads or reloads the guest-only library projection through `ReadingLibrary`. */
export class LoadGuestLibrary extends Command.Service<LoadGuestLibrary>()(
  "Library.loadGuest",
  {
    args: { attemptId: NonNegativeInt, reload: Schema.Boolean },
    success: GuestLibraryLoadResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return ({ attemptId, reload }) =>
        (reload ? library.reload : library.list).pipe(
          Effect.match({
            onSuccess: ({ revision, stories }) =>
              GuestLibraryLoadResult.Loaded({
                attemptId,
                revision,
                stories: Redacted.make(stories),
              }),
            onFailure: (error) =>
              GuestLibraryLoadResult.LoadFailed({
                attemptId,
                reason: error.reason,
              }),
          }),
        );
    }),
  );
}

/** Verifies that a selected guest story is openable before handing off its ID. */
export class OpenGuestStory extends Command.Service<OpenGuestStory>()(
  "Library.openGuestStory",
  {
    args: { attemptId: NonNegativeInt, storyId: StoryId },
    success: GuestStoryOpenResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return ({ attemptId, storyId }) =>
        library.open(storyId).pipe(
          Effect.match({
            onSuccess: (document) =>
              GuestStoryOpenResult.StoryOpened({
                attemptId,
                storyId: document.id,
              }),
            onFailure: (error) =>
              Match.value(error).pipe(
                Match.tagsExhaustive({
                  "Library.StoryNotFound": () =>
                    GuestStoryOpenResult.StoryMissing({ attemptId, storyId }),
                  "Library.PersistenceError": ({ reason }) =>
                    GuestStoryOpenResult.OpenFailed({
                      attemptId,
                      storyId,
                      reason,
                    }),
                }),
              ),
          }),
        );
    }),
  );
}

/** Live guest library command layer composed over `ReadingLibrary`. */
export const GuestLibraryCommandsLive: Layer.Layer<
  LoadGuestLibrary | OpenGuestStory,
  never,
  ReadingLibrary
> = Layer.mergeAll(LoadGuestLibrary.layer, OpenGuestStory.layer);

/**
 * Filters guest summaries for the active shelf while preserving persisted
 * `rank DESC` order and promoting `lastReadStoryId` to the top of `Up next`.
 */
export function visibleGuestStories(
  stories: ReadonlyArray<GuestStorySummary>,
  shelf: GuestLibraryShelf,
  lastReadStoryId?: StoryId,
): ReadonlyArray<GuestStorySummary> {
  const filtered = stories.filter((story) =>
    Match.value(shelf).pipe(
      Match.when("unread", () => !story.finished),
      Match.when("loved", () => story.favorite),
      Match.when("finished", () => story.finished),
      Match.exhaustive,
    ),
  );
  if (shelf !== "unread" || lastReadStoryId === undefined) {
    return filtered;
  }
  const resumeIndex = filtered.findIndex((story) =>
    sameStoryId(story.id, lastReadStoryId),
  );
  if (resumeIndex <= 0) {
    return filtered;
  }
  const current = filtered[resumeIndex];
  if (current === undefined) {
    return filtered;
  }
  return [
    current,
    ...filtered.slice(0, resumeIndex),
    ...filtered.slice(resumeIndex + 1),
  ];
}

/** Matches Swift `Story.source`: non-blank original author, stripped URL host, or device fallback. */
export function storySourceLabel(story: GuestStorySummary): string {
  const author = story.author;
  if (author !== undefined && author.trim().length > 0) {
    return author;
  }
  if (story.url !== undefined) {
    try {
      const hostname = new URL(story.url).hostname.replace(/^www\./i, "");
      if (hostname.length > 0) {
        return hostname;
      }
    } catch {
      // Relative or non-hierarchical URLs fall back to the device label.
    }
  }
  return "On my device";
}

/** Matches Swift `StoryRow` progress when reading has started on a non-empty story. */
export function storyProgressValue(
  story: GuestStorySummary,
): number | undefined {
  if (story.position <= 0 || story.paragraphCount <= 0) {
    return undefined;
  }
  return Math.min(1, (story.position + 1) / story.paragraphCount);
}

/** Builds a concise VoiceOver label for a guest library row, including progress when started. */
export function storyAccessibilityLabel(
  story: GuestStorySummary,
  resume: boolean,
): string {
  const title = story.title.trim().length > 0 ? story.title : "Untitled";
  const parts: Array<string> = [
    title,
    resume ? "Continue reading" : storySourceLabel(story),
  ];
  if (story.favorite) {
    parts.push("Loved");
  }
  if (story.finished) {
    parts.push("Finished");
  }
  if (story.noteCount > 0) {
    parts.push(story.noteCount === 1 ? "1 note" : `${story.noteCount} notes`);
  }
  const progress = storyProgressValue(story);
  if (progress !== undefined) {
    parts.push(`${Math.round(progress * 100)}% read`);
  }
  parts.push("Available offline");
  return parts.join(", ");
}

/** Privacy-safe recovery copy mapped from `LibraryPersistenceFailureReason`. */
export const guestLibraryFailureText: Readonly<
  Record<LibraryPersistenceFailureReason, string>
> = {
  unavailable:
    "Lyrid couldn’t open your downloads right now. The files are still on this device. Try again.",
  disk_full:
    "This device is out of storage space. Free up space and try again to open your downloads.",
  corrupt:
    "Lyrid couldn’t open your downloads because the local library data couldn’t be read. The files are still on this device.",
  unsupported_revision:
    "A newer version of Lyrid saved these downloads. Update Lyrid in the App Store to open them.",
  stale_commit:
    "Your downloads changed on this device while loading. Try again to refresh your library.",
};
