import { Match, Struct } from "effect";
import type { Story } from "../story/StoryCodec";
import type { ReaderSync } from "../story/StoryParts";
import type { SwiftUuid } from "../story/SwiftPrimitives";

type AccountStory = Story & { readonly sync: ReaderSync };
type NoteRow = NonNullable<ReaderSync["noteRows"]>[number];

interface NoteDecision {
  readonly story: AccountStory;
  readonly paragraph: number;
  readonly rows: ReadonlyArray<NoteRow>;
}

interface CreateParagraphNote extends NoteDecision {
  readonly _tag: "Create";
  readonly content: string;
  readonly words: string;
  readonly clientKey: string | undefined;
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
    }
  | { readonly _tag: "Updated"; readonly decision: UpdateParagraphNote }
  | { readonly _tag: "Removed"; readonly decision: RemoveParagraphNote };

function noteHTML(words: string): string {
  return `<p>${words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>")}</p>`;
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
  const owned = new Set(Object.values(noteIDs));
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
        noteRows: rows.filter((row) => !owned.has(row._id)),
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
  const attempted = story.sync.sendingNotes?.[index];
  const key = story.sync.noteKeys?.[index]?.toUpperCase();
  const tries =
    story.sync.noteTries?.[index] ??
    (attempted === undefined ? [] : [attempted]);
  const canAdopt = (candidate: NoteRow): boolean => {
    if (key === undefined) {
      return (
        candidate.clientKey === undefined ||
        candidate._id === story.sync.noteIDs[index]
      );
    }
    return (
      candidate.clientKey === key ||
      (candidate.clientKey === undefined &&
        candidate._id !== story.sync.noteIDs[index])
    );
  };
  let sync = story.sync;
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
  const updated = Struct.assign(story, { sync });
  const local = story.notes[index];
  const old = sync.notes[index];
  const row = rows.find((candidate) => candidate._id === sync.noteIDs[index]);
  if (
    (local === undefined || local === old) &&
    (sync.sendingNotes?.[index] !== undefined ||
      sync.noteKeys?.[index] !== undefined)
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
  const result = Match.value(acknowledgement).pipe(
    Match.tagsExhaustive({
      Created: ({ decision, noteId, body }): ParagraphNoteDecision => {
        if (
          decision.retry &&
          body !== null &&
          body.content !== decision.content
        ) {
          if (
            decision.earlier.some((words) => body.content === noteHTML(words))
          ) {
            return {
              ...decision,
              _tag: "Update",
              noteId,
              story: current,
            };
          }
          return {
            ...decision,
            story: current,
            clientKey: undefined,
            earlier: [],
            retry: false,
          };
        }
        return finish(
          current,
          decision.paragraph,
          decision.words,
          noteId,
          decision.rows,
        );
      },
      Updated: ({ decision }) =>
        finish(
          current,
          decision.paragraph,
          decision.words,
          decision.noteId,
          decision.rows,
        ),
      Removed: ({ decision }) =>
        finish(
          current,
          decision.paragraph,
          undefined,
          undefined,
          decision.rows.filter((row) => row._id !== decision.noteId),
        ),
    }),
  );
  if (current.sync.noteRows !== acknowledgement.decision.story.sync.noteRows) {
    return {
      ...result,
      story: Struct.assign(result.story, {
        sync:
          current.sync.noteRows === undefined
            ? Struct.omit(result.story.sync, ["noteRows"])
            : Struct.assign(result.story.sync, {
                noteRows: current.sync.noteRows,
              }),
      }),
    };
  }
  return result;
}
