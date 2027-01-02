import { Match, Schema, Struct } from "effect";
import type { Story } from "../story/StoryCodec";
import { ReaderSync } from "../story/StoryParts";
import type { SwiftUuid } from "../story/SwiftPrimitives";

type AccountStory = Story & { readonly sync: ReaderSync };
type NoteRow = NonNullable<ReaderSync["noteRows"]>[number];

const sameNoteRows = Schema.toEquivalence(
  Schema.Struct({ noteRows: ReaderSync.fields.noteRows }),
);

interface NoteDecision {
  readonly story: AccountStory;
  readonly paragraph: number;
  readonly rows: ReadonlyArray<NoteRow>;
}

interface CreateParagraphNote extends NoteDecision {
  readonly _tag: "Create";
  readonly content: string;
  readonly words: string;
  readonly clientKey: string;
  readonly earlier: ReadonlyArray<string>;
  readonly retry: boolean;
}

interface UpdateParagraphNote extends NoteDecision {
  readonly _tag: "Update";
  readonly noteId: string;
  readonly content: string;
  readonly words: string;
}

interface RemoveParagraphNote extends NoteDecision {
  readonly _tag: "Remove";
  readonly noteId: string;
}

export type ParagraphNoteDecision =
  | CreateParagraphNote
  | UpdateParagraphNote
  | RemoveParagraphNote
  | (NoteDecision & {
      readonly _tag: "Settled" | "Pending" | "Uncertain" | "Unplaced";
    });

export type ParagraphNoteAcknowledgement =
  | {
      readonly _tag: "Created";
      readonly decision: CreateParagraphNote;
      readonly noteId: string;
      readonly body: { readonly content: string } | null;
      readonly nextKey: SwiftUuid;
    }
  | { readonly _tag: "Updated"; readonly decision: UpdateParagraphNote }
  | { readonly _tag: "Removed"; readonly decision: RemoveParagraphNote };

interface ParagraphAttempt {
  readonly attempted: string | undefined;
  readonly key: string | undefined;
  readonly noteId: string | undefined;
  readonly tries: ReadonlyArray<string>;
}

function noteHTML(words: string): string {
  const escaped = words
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "<br>");
  return `<p>${escaped}</p>`;
}

function isParagraphNote(
  story: AccountStory,
  paragraph: number,
  row: NoteRow,
): boolean {
  if (row.annotationId !== undefined) return false;
  if (
    story.scripture !== undefined &&
    row.selectedText === "" &&
    row.highlightId !== undefined
  ) {
    return false;
  }
  const hint = row.paragraphIndex;
  const native =
    hint === undefined
      ? undefined
      : (story.pageSource?.nativeIndices?.[hint] ?? hint);
  return (
    native === undefined ||
    story.paragraphs[native] === undefined ||
    native === paragraph
  );
}

function unownedRows(
  story: AccountStory,
  noteIDs: ReaderSync["noteIDs"],
  rows: ReadonlyArray<NoteRow>,
): ReadonlyArray<NoteRow> {
  const owned = Object.entries(noteIDs);
  return rows.filter(
    (row) =>
      !owned.some(
        ([index, id]) =>
          row._id === id && isParagraphNote(story, Number(index), row),
      ),
  );
}

function withEntry<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  value: T | undefined,
): Record<string, T> {
  const next = { ...record };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

function clearAttempt(sync: ReaderSync, index: string) {
  return {
    sendingNotes: Struct.omit(sync.sendingNotes ?? {}, [index]),
    noteKeys: Struct.omit(sync.noteKeys ?? {}, [index]),
    noteTries: Struct.omit(sync.noteTries ?? {}, [index]),
  };
}

function withSending(
  sync: ReaderSync,
  index: string,
  words: string,
): ReaderSync {
  return Struct.assign(sync, {
    sendingNotes: { ...sync.sendingNotes, [index]: words },
  });
}

function applySettlement(
  story: AccountStory,
  paragraph: number,
  words: string | undefined,
  noteId: string | undefined,
  rows: ReadonlyArray<NoteRow>,
): AccountStory {
  const index = String(paragraph);
  const noteIDs = withEntry(story.sync.noteIDs, index, noteId);
  return Struct.assign(story, {
    sync: Struct.assign(story.sync, {
      notes: withEntry(story.sync.notes, index, words),
      noteIDs,
      ...clearAttempt(story.sync, index),
      noteRows: unownedRows(story, noteIDs, rows),
    }),
  });
}

function settleParagraphNote(
  story: AccountStory,
  paragraph: number,
  words: string | undefined,
  noteId: string | undefined,
  rows: ReadonlyArray<NoteRow>,
): ParagraphNoteDecision {
  const index = String(paragraph);
  const settled = applySettlement(story, paragraph, words, noteId, rows);
  return {
    _tag: story.notes[index] === words ? "Settled" : "Pending",
    paragraph,
    rows,
    story: settled,
  };
}

function hasForeignConflict(
  story: AccountStory,
  paragraph: number,
  sync: ReaderSync,
  rows: ReadonlyArray<NoteRow>,
): boolean {
  const index = String(paragraph);
  const pendingKey = sync.noteKeys?.[index]?.toUpperCase();
  return rows.some(
    (row) =>
      !isParagraphNote(story, paragraph, row) &&
      (row._id === sync.noteIDs[index] ||
        (pendingKey !== undefined && row.clientKey === pendingKey)),
  );
}

function attemptFor(sync: ReaderSync, index: string): ParagraphAttempt {
  const attempted = sync.sendingNotes?.[index];
  return {
    attempted,
    key: sync.noteKeys?.[index]?.toUpperCase(),
    noteId: sync.noteIDs[index],
    tries:
      sync.noteTries?.[index] ?? (attempted === undefined ? [] : [attempted]),
  };
}

function rowHasWords(row: NoteRow, quote: string, words: string): boolean {
  return (
    row.selectedText === quote &&
    row.contentPlain === words &&
    row.content === noteHTML(words)
  );
}

function canAdoptRow(
  story: AccountStory,
  paragraph: number,
  attempt: ParagraphAttempt,
  row: NoteRow,
): boolean {
  if (!isParagraphNote(story, paragraph, row)) return false;
  if (attempt.key === undefined) {
    if (attempt.attempted !== undefined && attempt.noteId !== undefined) {
      return row._id === attempt.noteId;
    }
    return row.clientKey === undefined || row._id === attempt.noteId;
  }
  return (
    row.clientKey === attempt.key ||
    (row.clientKey === undefined && row._id !== attempt.noteId)
  );
}

function adoptReply(
  story: AccountStory,
  paragraph: number,
  quote: string,
  rows: ReadonlyArray<NoteRow>,
  sync: ReaderSync,
  attempt: ParagraphAttempt,
): ReaderSync {
  const { attempted, key } = attempt;
  if (attempted === undefined && key === undefined) return sync;
  const acceptedByKey =
    key === undefined ? undefined : rows.find((row) => row.clientKey === key);
  const acceptedByWords =
    attempted === undefined
      ? undefined
      : rows.find(
          (row) =>
            canAdoptRow(story, paragraph, attempt, row) &&
            rowHasWords(row, quote, attempted),
        );
  const accepted = acceptedByKey ?? acceptedByWords;
  if (accepted === undefined) return sync;
  const index = String(paragraph);
  const acknowledged =
    attempt.tries.find((words) => accepted.content === noteHTML(words)) ??
    attempted ??
    attempt.tries.at(-1);
  return Struct.assign(sync, {
    notes: withEntry(sync.notes, index, acknowledged),
    noteIDs: { ...sync.noteIDs, [index]: accepted._id },
    ...clearAttempt(sync, index),
  });
}

export function reconcileParagraphNote(
  story: AccountStory,
  paragraph: number,
  rows: ReadonlyArray<NoteRow>,
  nextKey: SwiftUuid,
): ParagraphNoteDecision {
  const quote = story.paragraphs[paragraph];
  if (quote === undefined) return { story, paragraph, rows, _tag: "Unplaced" };
  const index = String(paragraph);
  const baseSync = hasForeignConflict(story, paragraph, story.sync, rows)
    ? applySettlement(story, paragraph, undefined, undefined, rows).sync
    : story.sync;
  const attempt = attemptFor(baseSync, index);
  const adoptedSync = adoptReply(
    story,
    paragraph,
    quote,
    rows,
    baseSync,
    attempt,
  );
  const sync = Struct.assign(adoptedSync, {
    noteRows: unownedRows(story, adoptedSync.noteIDs, rows),
  });
  const updated = Struct.assign(story, { sync });
  const local = story.notes[index];
  const old = sync.notes[index];
  const row = rows.find((candidate) => candidate._id === sync.noteIDs[index]);
  if (
    (local === undefined || local === old) &&
    (sync.noteKeys?.[index] !== undefined ||
      (sync.sendingNotes?.[index] !== undefined &&
        (local !== undefined || sync.noteIDs[index] === undefined)))
  ) {
    return { story: updated, paragraph, rows, _tag: "Uncertain" };
  }
  if (local === old) {
    const notes =
      row === undefined
        ? Struct.omit(story.notes, [index])
        : { ...story.notes, [index]: row.contentPlain };
    return settleParagraphNote(
      Struct.assign(updated, { notes }),
      paragraph,
      row?.contentPlain,
      row?._id,
      rows,
    );
  }
  if (local !== undefined) {
    const existing = rows.find(
      (candidate) =>
        canAdoptRow(story, paragraph, attempt, candidate) &&
        rowHasWords(candidate, quote, local),
    );
    if (existing !== undefined) {
      return settleParagraphNote(updated, paragraph, local, existing._id, rows);
    }
  }
  const unchangedRow =
    row !== undefined &&
    old !== undefined &&
    row.contentPlain === old &&
    row.content === noteHTML(old)
      ? row
      : undefined;
  if (local === undefined) {
    if (unchangedRow !== undefined) {
      return {
        story: updated,
        paragraph,
        rows,
        _tag: "Remove",
        noteId: unchangedRow._id,
      };
    }
    return settleParagraphNote(updated, paragraph, undefined, undefined, rows);
  }
  const pending = Struct.assign(updated, {
    sync: withSending(sync, index, local),
  });
  if (unchangedRow !== undefined) {
    return {
      story: pending,
      paragraph,
      rows,
      _tag: "Update",
      noteId: unchangedRow._id,
      content: noteHTML(local),
      words: local,
    };
  }
  const earlierKey = sync.noteKeys?.[index];
  const earlier = earlierKey === undefined ? [] : attempt.tries;
  const clientKey = earlierKey ?? nextKey;
  return {
    story: Struct.assign(pending, {
      sync: Struct.assign(pending.sync, {
        noteKeys: { ...sync.noteKeys, [index]: clientKey },
        noteTries: {
          ...sync.noteTries,
          [index]: [...earlier.filter((words) => words !== local), local],
        },
      }),
    }),
    paragraph,
    rows,
    _tag: "Create",
    content: noteHTML(local),
    words: local,
    clientKey: clientKey.toUpperCase(),
    earlier,
    retry: earlierKey !== undefined,
  };
}

function conflictsWithRow(
  story: AccountStory,
  paragraph: number,
  rows: ReadonlyArray<NoteRow>,
  noteId: string,
): boolean {
  return rows.some(
    (row) => row._id === noteId && !isParagraphNote(story, paragraph, row),
  );
}

function acknowledgeCreated(
  current: AccountStory,
  rows: ReadonlyArray<NoteRow>,
  index: string,
  key: string | undefined,
  decision: CreateParagraphNote,
  noteId: string,
  body: { readonly content: string } | null,
  nextKey: SwiftUuid,
): ParagraphNoteDecision {
  const paragraph = decision.paragraph;
  if (
    key !== decision.clientKey ||
    current.sync.sendingNotes?.[index] !== decision.words
  ) {
    return { story: current, paragraph, rows, _tag: "Pending" };
  }
  if (conflictsWithRow(current, paragraph, rows, noteId)) {
    const reset = applySettlement(
      current,
      paragraph,
      undefined,
      undefined,
      rows,
    );
    return reconcileParagraphNote(reset, paragraph, rows, nextKey);
  }
  if (decision.retry && body !== null && body.content !== decision.content) {
    const previous = decision.earlier.find(
      (words) => body.content === noteHTML(words),
    );
    if (previous !== undefined) {
      const accepted = settleParagraphNote(
        current,
        paragraph,
        previous,
        noteId,
        rows,
      );
      return {
        story: Struct.assign(accepted.story, {
          sync: withSending(accepted.story.sync, index, decision.words),
        }),
        paragraph,
        rows,
        _tag: "Update",
        noteId,
        words: decision.words,
        content: decision.content,
      };
    }
    return {
      ...decision,
      rows,
      story: Struct.assign(current, {
        sync: Struct.assign(current.sync, {
          sendingNotes: {
            ...current.sync.sendingNotes,
            [index]: decision.words,
          },
          noteKeys: { ...current.sync.noteKeys, [index]: nextKey },
          noteTries: { ...current.sync.noteTries, [index]: [decision.words] },
        }),
      }),
      clientKey: nextKey.toUpperCase(),
      earlier: [],
      retry: false,
    };
  }
  return settleParagraphNote(current, paragraph, decision.words, noteId, rows);
}

function acknowledgeUpdated(
  current: AccountStory,
  rows: ReadonlyArray<NoteRow>,
  index: string,
  key: string | undefined,
  decision: UpdateParagraphNote,
): ParagraphNoteDecision {
  const { paragraph } = decision;
  if (
    key !== undefined ||
    current.sync.noteIDs[index] !== decision.noteId ||
    current.sync.sendingNotes?.[index] !== decision.words ||
    conflictsWithRow(current, paragraph, rows, decision.noteId)
  ) {
    return { story: current, paragraph, rows, _tag: "Pending" };
  }
  return settleParagraphNote(
    current,
    paragraph,
    decision.words,
    decision.noteId,
    rows,
  );
}

function acknowledgeRemoved(
  current: AccountStory,
  rows: ReadonlyArray<NoteRow>,
  index: string,
  key: string | undefined,
  decision: RemoveParagraphNote,
): ParagraphNoteDecision {
  const { paragraph } = decision;
  if (
    key !== undefined ||
    current.sync.noteIDs[index] !== decision.noteId ||
    conflictsWithRow(current, paragraph, rows, decision.noteId)
  ) {
    return { story: current, paragraph, rows, _tag: "Pending" };
  }
  return settleParagraphNote(
    current,
    paragraph,
    undefined,
    undefined,
    rows.filter((row) => row._id !== decision.noteId),
  );
}

export function acknowledgeParagraphNote(
  current: AccountStory,
  acknowledgement: ParagraphNoteAcknowledgement,
): ParagraphNoteDecision {
  const paragraph = acknowledgement.decision.paragraph;
  const index = String(paragraph);
  const key = current.sync.noteKeys?.[index]?.toUpperCase();
  const { decision } = acknowledgement;
  const rows = !sameNoteRows(current.sync, decision.story.sync)
    ? (current.sync.noteRows ?? [])
    : decision.rows;
  return Match.value(acknowledgement).pipe(
    Match.tagsExhaustive({
      Created: ({ decision, noteId, body, nextKey }) =>
        acknowledgeCreated(
          current,
          rows,
          index,
          key,
          decision,
          noteId,
          body,
          nextKey,
        ),
      Updated: ({ decision }) =>
        acknowledgeUpdated(current, rows, index, key, decision),
      Removed: ({ decision }) =>
        acknowledgeRemoved(current, rows, index, key, decision),
    }),
  );
}
