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

type SentDecision<D extends ParagraphNoteDecision> = Omit<D, "story"> & {
  readonly story: { readonly sync: Pick<ReaderSync, "noteRows"> };
};

export type ParagraphNoteAcknowledgement =
  | {
      readonly _tag: "Created";
      readonly decision: SentDecision<CreateParagraphNote>;
      readonly noteId: string;
      readonly body: { readonly content: string } | null;
      readonly nextKey: SwiftUuid;
    }
  | {
      readonly _tag: "Updated";
      readonly decision: SentDecision<UpdateParagraphNote>;
    }
  | {
      readonly _tag: "Removed";
      readonly decision: SentDecision<RemoveParagraphNote>;
    };

function noteHTML(words: string): string {
  return `<p>${words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>")}</p>`;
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

function finish(
  story: AccountStory,
  paragraph: number,
  words: string | undefined,
  noteId: string | undefined,
  rows: ReadonlyArray<NoteRow>,
): ParagraphNoteDecision {
  const key = String(paragraph);
  const notes = { ...story.sync.notes };
  const noteIDs = { ...story.sync.noteIDs };
  if (words === undefined) delete notes[key];
  else notes[key] = words;
  if (noteId === undefined) delete noteIDs[key];
  else noteIDs[key] = noteId;
  return {
    _tag: story.notes[key] === words ? "Settled" : "Pending",
    paragraph,
    rows,
    story: Struct.assign(story, {
      sync: Struct.assign(story.sync, {
        notes,
        noteIDs,
        sendingNotes: Struct.omit(story.sync.sendingNotes ?? {}, [key]),
        noteKeys: Struct.omit(story.sync.noteKeys ?? {}, [key]),
        noteTries: Struct.omit(story.sync.noteTries ?? {}, [key]),
        noteRows: unownedRows(story, noteIDs, rows),
      }),
    }),
  };
}

export function reconcileParagraphNote(
  story: AccountStory,
  paragraph: number,
  rows: ReadonlyArray<NoteRow>,
  nextKey: SwiftUuid,
): ParagraphNoteDecision {
  const context = { story, paragraph, rows };
  const quote = story.paragraphs[paragraph];
  if (quote === undefined) return { ...context, _tag: "Unplaced" };
  const index = String(paragraph);
  let sync = story.sync;
  const pendingKey = sync.noteKeys?.[index]?.toUpperCase();
  if (
    rows.some(
      (row) =>
        !isParagraphNote(story, paragraph, row) &&
        (row._id === sync.noteIDs[index] ||
          (pendingKey !== undefined && row.clientKey === pendingKey)),
    )
  ) {
    sync = finish(story, paragraph, undefined, undefined, rows).story.sync;
  }
  const attempted = sync.sendingNotes?.[index];
  const key = sync.noteKeys?.[index]?.toUpperCase();
  const noteId = sync.noteIDs[index];
  const tries =
    sync.noteTries?.[index] ?? (attempted === undefined ? [] : [attempted]);
  const canAdopt = (candidate: NoteRow): boolean => {
    if (!isParagraphNote(story, paragraph, candidate)) return false;
    if (key === undefined) {
      if (attempted !== undefined && noteId !== undefined) {
        return candidate._id === noteId;
      }
      return candidate.clientKey === undefined || candidate._id === noteId;
    }
    return (
      candidate.clientKey === key ||
      (candidate.clientKey === undefined && candidate._id !== noteId)
    );
  };
  if (attempted !== undefined || key !== undefined) {
    const accepted =
      rows.find((row) => key !== undefined && row.clientKey === key) ??
      rows.find(
        (row) =>
          canAdopt(row) &&
          attempted !== undefined &&
          row.selectedText === quote &&
          row.contentPlain === attempted &&
          row.content === noteHTML(attempted),
      );
    if (accepted !== undefined) {
      const acknowledged =
        tries.find((words) => accepted.content === noteHTML(words)) ??
        attempted ??
        tries.at(-1);
      const notes = { ...sync.notes };
      if (acknowledged === undefined) delete notes[index];
      else notes[index] = acknowledged;
      sync = Struct.assign(sync, {
        notes,
        noteIDs: { ...sync.noteIDs, [index]: accepted._id },
        sendingNotes: Struct.omit(sync.sendingNotes ?? {}, [index]),
        noteKeys: Struct.omit(sync.noteKeys ?? {}, [index]),
        noteTries: Struct.omit(sync.noteTries ?? {}, [index]),
      });
    }
  }
  sync = Struct.assign(sync, {
    noteRows: unownedRows(story, sync.noteIDs, rows),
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
    return { ...context, story: updated, _tag: "Uncertain" };
  }
  if (local === old) {
    const notes = { ...story.notes };
    if (row === undefined) delete notes[index];
    else notes[index] = row.contentPlain;
    return finish(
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
        canAdopt(candidate) &&
        candidate.selectedText === quote &&
        candidate.contentPlain === local &&
        candidate.content === noteHTML(local),
    );
    if (existing !== undefined) {
      return finish(updated, paragraph, local, existing._id, rows);
    }
  }
  const unchanged =
    row !== undefined &&
    row.contentPlain === old &&
    row.content === noteHTML(old);
  if (local === undefined) {
    if (unchanged) {
      return { ...context, story: updated, _tag: "Remove", noteId: row._id };
    }
    return finish(updated, paragraph, undefined, undefined, rows);
  }
  const pending = Struct.assign(updated, {
    sync: Struct.assign(sync, {
      sendingNotes: { ...sync.sendingNotes, [index]: local },
    }),
  });
  if (unchanged) {
    return {
      ...context,
      story: pending,
      _tag: "Update",
      noteId: row._id,
      content: noteHTML(local),
      words: local,
    };
  }
  const earlierKey = sync.noteKeys?.[index];
  const earlier = earlierKey === undefined ? [] : tries;
  const clientKey = earlierKey ?? nextKey;
  return {
    ...context,
    _tag: "Create",
    story: Struct.assign(pending, {
      sync: Struct.assign(pending.sync, {
        noteKeys: { ...sync.noteKeys, [index]: clientKey },
        noteTries: {
          ...sync.noteTries,
          [index]: [...earlier.filter((words) => words !== local), local],
        },
      }),
    }),
    content: noteHTML(local),
    words: local,
    clientKey: clientKey.toUpperCase(),
    earlier,
    retry: earlierKey !== undefined,
  };
}

export function acknowledgeParagraphNote(
  current: AccountStory,
  acknowledgement: ParagraphNoteAcknowledgement,
): ParagraphNoteDecision {
  const paragraph = acknowledgement.decision.paragraph;
  const index = String(paragraph);
  const key = current.sync.noteKeys?.[index]?.toUpperCase();
  const rows = !sameNoteRows(current.sync, acknowledgement.decision.story.sync)
    ? (current.sync.noteRows ?? [])
    : acknowledgement.decision.rows;
  const context = { story: current, paragraph, rows };
  const conflicts = (noteId: string): boolean =>
    rows.some(
      (row) => row._id === noteId && !isParagraphNote(current, paragraph, row),
    );
  return Match.value(acknowledgement).pipe(
    Match.tagsExhaustive({
      Created: ({ decision, noteId, body, nextKey }): ParagraphNoteDecision => {
        if (
          key !== decision.clientKey ||
          current.sync.sendingNotes?.[index] !== decision.words
        ) {
          return { ...context, _tag: "Pending" };
        }
        if (conflicts(noteId)) {
          return reconcileParagraphNote(
            finish(current, paragraph, undefined, undefined, rows).story,
            paragraph,
            rows,
            nextKey,
          );
        }
        if (
          decision.retry &&
          body !== null &&
          body.content !== decision.content
        ) {
          const previous = decision.earlier.find(
            (words) => body.content === noteHTML(words),
          );
          if (previous !== undefined) {
            const accepted = finish(current, paragraph, previous, noteId, rows);
            return {
              ...context,
              _tag: "Update",
              noteId,
              words: decision.words,
              content: decision.content,
              story: Struct.assign(accepted.story, {
                sync: Struct.assign(accepted.story.sync, {
                  sendingNotes: {
                    ...accepted.story.sync.sendingNotes,
                    [index]: decision.words,
                  },
                }),
              }),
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
                noteTries: {
                  ...current.sync.noteTries,
                  [index]: [decision.words],
                },
              }),
            }),
            clientKey: nextKey.toUpperCase(),
            earlier: [],
            retry: false,
          };
        }
        return finish(
          current,
          decision.paragraph,
          decision.words,
          noteId,
          rows,
        );
      },
      Updated: ({ decision }): ParagraphNoteDecision => {
        if (
          key !== undefined ||
          current.sync.noteIDs[index] !== decision.noteId ||
          current.sync.sendingNotes?.[index] !== decision.words ||
          conflicts(decision.noteId)
        ) {
          return { ...context, _tag: "Pending" };
        }
        return finish(
          current,
          decision.paragraph,
          decision.words,
          decision.noteId,
          rows,
        );
      },
      Removed: ({ decision }): ParagraphNoteDecision => {
        if (
          key !== undefined ||
          current.sync.noteIDs[index] !== decision.noteId ||
          conflicts(decision.noteId)
        ) {
          return { ...context, _tag: "Pending" };
        }
        return finish(
          current,
          decision.paragraph,
          undefined,
          undefined,
          rows.filter((row) => row._id !== decision.noteId),
        );
      },
    }),
  );
}
