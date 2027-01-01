import { Option, Schema } from "effect";
import type { Story } from "../story/StoryCodec";
import type { PassageInk, ReaderSync } from "../story/StoryParts";
import type { StoryId, SwiftUuid } from "../story/SwiftPrimitives";
import type { LocalAccountKey } from "./AccountKey";

const EMPTY_RECORD: Readonly<Record<string, string>> = {};

/**
 * Opaque canonical shelf key pairing duplicate local copies of the same
 * account item, matching Swift `Story.shelf`
 * (`[accountID, remoteID, sync?.unitKey ?? ""]` when `parted !== true`).
 */
export const StoryShelfKey = Schema.NonEmptyString.pipe(
  Schema.brand("StoryShelfKey"),
);
export type StoryShelfKey = typeof StoryShelfKey.Type;

function stringRecordsEqual(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  const a = left ?? EMPTY_RECORD;
  const b = right ?? EMPTY_RECORD;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

function markSetsEqual(
  storyMarks: ReadonlySet<number>,
  syncMarks: Readonly<Record<string, string>> | undefined,
): boolean {
  const marks = syncMarks ?? EMPTY_RECORD;
  if (Object.keys(marks).length !== storyMarks.size) return false;
  for (const index of storyMarks) {
    if (!Object.hasOwn(marks, String(index))) return false;
  }
  return true;
}

function passageInkEqual(left: PassageInk, right: PassageInk): boolean {
  if (
    left.id.toLowerCase() !== right.id.toLowerCase() ||
    left.remote !== right.remote ||
    left.paragraph !== right.paragraph ||
    left.text !== right.text ||
    left.offset !== right.offset ||
    left.kind !== right.kind ||
    left.color !== right.color ||
    left.imported !== right.imported ||
    left.sentParagraph !== right.sentParagraph ||
    left.sentOccurrence !== right.sentOccurrence
  ) {
    return false;
  }
  if (left.pieces === undefined || right.pieces === undefined) {
    return left.pieces === right.pieces;
  }
  if (left.pieces.length !== right.pieces.length) return false;
  const rightPieces = right.pieces;
  return left.pieces.every((piece, index) => {
    const other = rightPieces[index];
    return (
      other !== undefined &&
      piece.paragraph === other.paragraph &&
      piece.offset === other.offset &&
      piece.length === other.length
    );
  });
}

function inkMapsEqual(
  left: ReadonlyMap<SwiftUuid, PassageInk> | undefined,
  right: ReadonlyMap<SwiftUuid, PassageInk> | undefined,
): boolean {
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  if (left === undefined || right === undefined || left.size === 0) {
    return true;
  }
  const rightByKey = new Map<string, PassageInk>();
  for (const [key, value] of right.entries()) {
    rightByKey.set(key.toLowerCase(), value);
  }
  for (const [key, leftValue] of left.entries()) {
    const rightValue = rightByKey.get(key.toLowerCase());
    if (rightValue === undefined || !passageInkEqual(leftValue, rightValue)) {
      return false;
    }
  }
  return true;
}

function threadsWaiting(story: Story, sync: ReaderSync | undefined): boolean {
  return (
    (sync?.droppedThreads !== undefined && sync.droppedThreads.length > 0) ||
    story.threads?.some(
      (thread) => thread.kept && thread.localOnly !== true && thread.dirty,
    ) === true
  );
}

/**
 * Returns the canonical shelf identity for `story`, or `Option.none()` when
 * `parted === true` or `accountID` / `remoteID` is absent, matching Swift
 * `Story.shelf`.
 */
export function storyShelfKey(story: Story): Option.Option<StoryShelfKey> {
  if (
    story.parted === true ||
    story.accountID === undefined ||
    story.remoteID === undefined
  ) {
    return Option.none();
  }
  return Option.some(
    StoryShelfKey.make(
      JSON.stringify([
        story.accountID,
        story.remoteID,
        story.sync?.unitKey ?? "",
      ]),
    ),
  );
}

/**
 * Returns whether `story` has local account changes waiting to sync, matching
 * Swift `ReaderSync.pending(_:)` (`false` when `story.sync` is absent).
 */
export function hasPendingSync(story: Story): boolean {
  const sync = story.sync;
  if (sync === undefined) return false;
  const syncImpressions = sync.impressions ?? [];
  const storyImpressions = story.impressions ?? [];
  return (
    (sync.sendingNotes !== undefined &&
      Object.keys(sync.sendingNotes).length > 0) ||
    (story.readingTimes !== undefined && story.readingTimes.size > 0) ||
    !stringRecordsEqual(sync.notes, story.notes) ||
    story.dictionaryLookups?.some((lookup) => lookup.localOnly !== true) ===
      true ||
    sync.sendingStroke !== undefined ||
    !inkMapsEqual(story.ink, sync.ink) ||
    !markSetsEqual(story.marks, sync.marks) ||
    sync.favorite !== story.favorite ||
    sync.saved !== (story.saved ?? false) ||
    sync.finished !== story.finished ||
    sync.position !== story.position ||
    sync.reflection !== story.reflection ||
    sync.rating !== story.rating ||
    !stringRecordsEqual(sync.answers, story.keptAnswers) ||
    syncImpressions.length !== storyImpressions.length ||
    syncImpressions.some((tag, index) => tag !== storyImpressions[index]) ||
    sync.response !== story.response ||
    threadsWaiting(story, sync) ||
    (sync.hiddenRemarks !== undefined && sync.hiddenRemarks.length > 0) ||
    (sync.queuedReplies !== undefined && sync.queuedReplies.length > 0)
  );
}

/**
 * Returns whether `story` holds local writing, drafts, lookups, marks, or
 * non-account threads that have not reached the account, matching Swift
 * `Story.holdsUnsentWords` (comparing against an empty `ReaderSync` baseline
 * when `story.sync` is absent).
 */
export function holdsUnsentWords(story: Story): boolean {
  const sync = story.sync;
  return (
    (story.dictionaryLookups !== undefined &&
      story.dictionaryLookups.length > 0) ||
    (sync?.sendingNotes !== undefined &&
      Object.keys(sync.sendingNotes).length > 0) ||
    sync?.sendingStroke !== undefined ||
    !stringRecordsEqual(story.notes, sync?.notes) ||
    !inkMapsEqual(story.ink, sync?.ink) ||
    !markSetsEqual(story.marks, sync?.marks) ||
    !stringRecordsEqual(story.keptAnswers, sync?.answers) ||
    story.reflection !== sync?.reflection ||
    story.response !== sync?.response ||
    threadsWaiting(story, sync) ||
    story.threads?.some(
      (thread) =>
        thread.remoteID === undefined ||
        !thread.kept ||
        thread.refused === true,
    ) === true ||
    (story.drafts !== undefined && Object.keys(story.drafts).length > 0)
  );
}

/**
 * Returns whether an account download may be evicted or cleared from this
 * device, matching Swift `Library.canRelease(_:)`. Refuses guest stories,
 * inactive or other-account stories, parted copies, active reading items,
 * stories with pending sync or unsent words, and stories paired with a twin
 * on the same shelf.
 */
export function canReleaseStory(
  story: Story,
  activeAccountKey: LocalAccountKey | null,
  readingIds: ReadonlySet<StoryId>,
  twins: ReadonlyArray<Story>,
): boolean {
  if (
    story.sync === undefined ||
    activeAccountKey === null ||
    story.accountID !== activeAccountKey ||
    story.parted === true ||
    hasPendingSync(story) ||
    holdsUnsentWords(story)
  ) {
    return false;
  }
  const storyIdLower = story.id.toLowerCase();
  for (const id of readingIds) {
    if (id.toLowerCase() === storyIdLower) return false;
  }
  const targetShelf = Option.getOrUndefined(storyShelfKey(story));
  return !twins.some(
    (twin) => Option.getOrUndefined(storyShelfKey(twin)) === targetShelf,
  );
}
