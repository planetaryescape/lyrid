import { Schema, Struct } from "effect";
import type { Story } from "../story/StoryCodec";
import { LineLook, PassageInk } from "../story/StoryParts";
import type { ArticleAccess, BookUnitAccess } from "../sync/NoteAccess";
import type { NoteRow } from "../sync/NoteQueries";
import type { ParagraphNoteDecision } from "../sync/ParagraphNoteReconciliation";
import {
  NonNegativeInt,
  ParagraphIndexKey,
  StoryId,
  SwiftInt,
  SwiftUrl,
  SwiftUuid,
} from "../story/SwiftPrimitives";
import {
  type LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  StoreRevision,
} from "./LibraryPersistence";

/** Per-story committed edit generation used to fence stale note writes. */
export const StoryGeneration = NonNegativeInt.pipe(
  Schema.brand("StoryGeneration"),
);
export type StoryGeneration = typeof StoryGeneration.Type;

/** Raised when a requested story does not exist in the visible guest projection. */
export class LibraryStoryNotFound extends Schema.TaggedError<
  LibraryStoryNotFound,
  { readonly brand: unique symbol }
>()("Library.StoryNotFound", {
  storyId: StoryId,
}) {}

/** Raised when a note save targets a paragraph index outside the story's paragraphs. */
export class LibraryInvalidAnchor extends Schema.TaggedError<
  LibraryInvalidAnchor,
  { readonly brand: unique symbol }
>()("Library.InvalidAnchor", {
  storyId: StoryId,
  paragraphIndex: Schema.Finite,
}) {}

/** Reachable expected failures for `ReadingLibrary.list` and `ReadingLibrary.reload`. */
export type LibraryLoadError = LibraryPersistenceError;

/** Reachable expected failures for `ReadingLibrary.open`. */
export type LibraryOpenError = LibraryPersistenceError | LibraryStoryNotFound;

/** Reachable expected failures for `ReadingLibrary.saveNote`. */
export type SaveNoteError =
  | LibraryPersistenceError
  | LibraryStoryNotFound
  | LibraryInvalidAnchor;

/** Guest-only library row summary excluding hidden account and sync internals. */
export const GuestStorySummary = Schema.Struct({
  id: StoryId,
  rank: SwiftInt,
  generation: StoryGeneration,
  title: Schema.String,
  author: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(SwiftUrl),
  paragraphCount: NonNegativeInt,
  noteCount: NonNegativeInt,
  position: NonNegativeInt,
  finished: Schema.Boolean,
  favorite: Schema.Boolean,
  summary: Schema.String,
});
export interface GuestStorySummary extends Schema.Schema.Type<
  typeof GuestStorySummary
> {}

/** Guest-only library projection sorted by persisted `rank DESC`. */
export const GuestLibrarySnapshot = Schema.Struct({
  revision: StoreRevision,
  stories: Schema.Array(GuestStorySummary),
});
export interface GuestLibrarySnapshot extends Schema.Schema.Type<
  typeof GuestLibrarySnapshot
> {}

/** Guest-only open reading document carrying UTF-16 formatting and mark anchors. */
export const GuestStoryDocument = Schema.Struct({
  id: StoryId,
  rank: SwiftInt,
  generation: StoryGeneration,
  title: Schema.String,
  author: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(SwiftUrl),
  paragraphs: Schema.Array(Schema.String),
  looks: Schema.optionalKey(Schema.Record(ParagraphIndexKey, LineLook)),
  notes: Schema.Record(ParagraphIndexKey, Schema.String),
  marks: Schema.ReadonlySet(NonNegativeInt),
  ink: Schema.optionalKey(Schema.ReadonlyMap(SwiftUuid, PassageInk)),
  position: NonNegativeInt,
  audioPosition: NonNegativeInt,
  finished: Schema.Boolean,
  favorite: Schema.Boolean,
  summary: Schema.String,
});
export interface GuestStoryDocument extends Schema.Schema.Type<
  typeof GuestStoryDocument
> {}

/** Explicit operation input for saving or clearing a guest paragraph margin note. */
export const SaveNoteInput = Schema.Struct({
  storyId: StoryId,
  paragraphIndex: NonNegativeInt,
  expectedGeneration: StoryGeneration,
  text: Schema.String,
});
export interface SaveNoteInput extends Schema.Schema.Type<
  typeof SaveNoteInput
> {}

export const AccountEpoch = NonNegativeInt.pipe(Schema.brand("AccountEpoch"));
export type AccountEpoch = typeof AccountEpoch.Type;

export const AccountLibrarySnapshot = Schema.Struct({
  ...GuestLibrarySnapshot.fields,
  accountEpoch: AccountEpoch,
});
export interface AccountLibrarySnapshot extends Schema.Schema.Type<
  typeof AccountLibrarySnapshot
> {}

export const AccountStoryDocument = Schema.Struct({
  ...GuestStoryDocument.fields,
  accountEpoch: AccountEpoch,
});
export interface AccountStoryDocument extends Schema.Schema.Type<
  typeof AccountStoryDocument
> {}

export const SaveAccountNoteInput = Schema.Struct({
  ...SaveNoteInput.fields,
  expectedAccountEpoch: AccountEpoch,
});
export interface SaveAccountNoteInput extends Schema.Schema.Type<
  typeof SaveAccountNoteInput
> {}

export interface PrepareAccountParagraphNoteInput extends Omit<
  SaveAccountNoteInput,
  "text"
> {
  readonly scope: ArticleAccess | BookUnitAccess;
  readonly rows: ReadonlyArray<NoteRow>;
  readonly nextKey: SwiftUuid;
}

export type AccountParagraphNoteAction =
  | (Omit<
      Extract<ParagraphNoteDecision, { readonly _tag: "Create" }>,
      "story" | "rows" | "paragraph"
    > & { readonly selectedText: string })
  | Omit<
      Extract<ParagraphNoteDecision, { readonly _tag: "Update" }>,
      "story" | "rows" | "paragraph"
    >
  | Omit<
      Extract<ParagraphNoteDecision, { readonly _tag: "Remove" }>,
      "story" | "rows" | "paragraph"
    >
  | { readonly _tag: "Settled" | "Pending" | "Uncertain" | "Unplaced" };

export interface PreparedAccountParagraphNote extends LocalSave {
  readonly storyId: StoryId;
  readonly paragraphIndex: number;
  readonly accountEpoch: AccountEpoch;
  readonly scope: ArticleAccess | BookUnitAccess;
  readonly action: AccountParagraphNoteAction;
  readonly acknowledgement?: AccountParagraphNoteReceipt;
}

export const AccountParagraphNoteReceipt = Schema.Symbol.pipe(
  Schema.brand("AccountParagraphNoteReceipt"),
);
export type AccountParagraphNoteReceipt =
  typeof AccountParagraphNoteReceipt.Type;

export interface AcknowledgeAccountParagraphNoteInput {
  readonly receipt: AccountParagraphNoteReceipt;
  readonly outcome:
    | {
        readonly _tag: "Created";
        readonly noteId: string;
        readonly body: { readonly content: string } | null;
        readonly nextKey: SwiftUuid;
      }
    | { readonly _tag: "Updated" | "Removed" };
}

export class LibraryNoteReconciliationRequired extends Schema.TaggedError<
  LibraryNoteReconciliationRequired,
  { readonly brand: unique symbol }
>()("Library.NoteReconciliationRequired", {}) {}

export const UnsentLibraryChanges = Schema.Struct({
  revision: StoreRevision,
  accountEpoch: AccountEpoch,
  storyCount: NonNegativeInt,
  hiddenTwinCount: NonNegativeInt,
});
export interface UnsentLibraryChanges extends Schema.Schema.Type<
  typeof UnsentLibraryChanges
> {}

/** Truthful local durability acknowledgement returned only after persistence commits. */
export const LocalSave = Schema.TaggedStruct("SavedOnDevice", {
  revision: StoreRevision,
  generation: StoryGeneration,
});
export interface LocalSave extends Schema.Schema.Type<typeof LocalSave> {}

/** Privacy-safe lifecycle and mutation events published on `ReadingLibrary.changes`. */
export type LibraryEvent =
  | {
      readonly _tag: "Loaded";
      readonly revision: StoreRevision;
      readonly guestCount: number;
    }
  | {
      readonly _tag: "LoadFailed";
      readonly reason: LibraryPersistenceFailureReason;
    }
  | {
      readonly _tag: "NoteSaved";
      readonly storyId: StoryId;
      readonly paragraphIndex: number;
      readonly revision: StoreRevision;
      readonly generation: StoryGeneration;
    };

/** Projects a canonical guest `Story` into its list summary without exposing account fields. */
export function projectGuestStorySummary(
  story: Story,
  rank: number,
  generation: StoryGeneration,
): GuestStorySummary {
  return {
    id: story.id,
    rank,
    generation,
    title: story.title,
    ...(story.author !== undefined ? { author: story.author } : {}),
    ...(story.url !== undefined ? { url: story.url } : {}),
    paragraphCount: story.paragraphs.length,
    noteCount: Object.keys(story.notes).length,
    position: story.position,
    finished: story.finished,
    favorite: story.favorite,
    summary: story.summary,
  };
}

/** Projects a canonical guest `Story` into a read-only document preserving UTF-16 anchors. */
export function projectGuestStoryDocument(
  story: Story,
  rank: number,
  generation: StoryGeneration,
): GuestStoryDocument {
  return {
    id: story.id,
    rank,
    generation,
    title: story.title,
    ...(story.author !== undefined ? { author: story.author } : {}),
    ...(story.url !== undefined ? { url: story.url } : {}),
    paragraphs: [...story.paragraphs],
    ...(story.looks !== undefined ? { looks: { ...story.looks } } : {}),
    notes: { ...story.notes },
    marks: new Set(story.marks),
    ...(story.ink !== undefined ? { ink: new Map(story.ink) } : {}),
    position: story.position,
    audioPosition: story.audioPosition,
    finished: story.finished,
    favorite: story.favorite,
    summary: story.summary,
  };
}

/**
 * Updates or deletes `story.notes[paragraphIndex]` while preserving every other
 * field and anchor on `story`. Returns the same reference when unchanged.
 */
export function applyParagraphNote(
  story: Story,
  paragraphIndex: number,
  text: string,
): Story {
  const key = String(paragraphIndex);
  const existing = story.notes[key];
  if (text.length === 0) {
    if (existing === undefined) return story;
    const nextNotes: Record<string, string> = {};
    for (const [entryKey, value] of Object.entries(story.notes)) {
      if (entryKey !== key) {
        nextNotes[entryKey] = value;
      }
    }
    return Struct.assign(story, { notes: nextNotes });
  }
  if (existing === text) return story;
  return Struct.assign(story, { notes: { ...story.notes, [key]: text } });
}

function storyContainsQuote(
  paragraphs: ReadonlyArray<string>,
  quote: string,
): boolean {
  const target = quote.trim().replace(/\s+/g, " ");
  if (target.length === 0) return false;
  for (const paragraph of paragraphs) {
    if (
      paragraph === target ||
      paragraph.trim().replace(/\s+/g, " ").includes(target)
    ) {
      return true;
    }
  }
  const compactTarget = quote.replace(/\s+/g, "");
  if (compactTarget.length < 12) return false;
  return paragraphs
    .map((paragraph) => paragraph.replace(/\s+/g, ""))
    .join("")
    .includes(compactTarget);
}

/**
 * Matches Swift `Story.holdingOnlyItsOwnWords()`: clears `selectedText` from
 * `sync.noteRows` on scripture stories when the quote does not appear in the
 * story's own paragraphs so restricted text cannot be persisted.
 */
export function holdingOnlyItsOwnWords(story: Story): Story {
  if (story.scripture === undefined || story.sync?.noteRows === undefined) {
    return story;
  }
  let changed = false;
  const nextRows = story.sync.noteRows.map((row) => {
    if (
      row.selectedText.length === 0 ||
      storyContainsQuote(story.paragraphs, row.selectedText)
    ) {
      return row;
    }
    changed = true;
    return { ...row, selectedText: "" };
  });
  if (!changed) return story;
  return Struct.assign(story, {
    sync: Struct.assign(story.sync, { noteRows: nextRows }),
  });
}
