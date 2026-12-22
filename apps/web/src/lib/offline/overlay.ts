import { advanceProgress, nextUnitIndex } from "@lyrid/backend/book-picks";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { furthestParagraph } from "@lyrid/backend/reading-activity";
import type { ThreadPreview } from "../reader-previews";
import type {
  OfflineArticleData,
  OfflineArticleRecord,
  OfflineBookProgress,
  OfflineHighlight,
  OfflineMutation,
  OfflineNote,
  OfflineOutboxState,
  OfflineThread,
  ReadPlace,
} from "./types";

const HIGHLIGHT_TEMP_PREFIX = "offline:highlight:";
const NOTE_TEMP_PREFIX = "offline:note:";
const ANSWER_TEMP_PREFIX = "offline:answer:";
const TEMP_PREFIXES = {
  highlight: HIGHLIGHT_TEMP_PREFIX,
  note: NOTE_TEMP_PREFIX,
  answer: ANSWER_TEMP_PREFIX,
} as const;

export function offlineTempId(
  kind: keyof typeof TEMP_PREFIXES,
  clientKey: string,
) {
  return `${TEMP_PREFIXES[kind]}${clientKey}`;
}

export function isOfflineTempId(id: string) {
  return Object.values(TEMP_PREFIXES).some((prefix) => id.startsWith(prefix));
}

function previewText(text: string, max = 360) {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max).join("")}…` : text;
}

function sameScope(
  entryArticleId: string,
  entryUnitIndex: number | undefined,
  articleId: string,
  unitIndex: number | undefined,
) {
  return entryArticleId === articleId && entryUnitIndex === unitIndex;
}

function mayBeSaved(create: OfflineMutation) {
  return Boolean(create.sending) || (create.attempts > 0 && !create.blocked);
}

const READER_WORK: ReadonlySet<OfflineMutation["type"]> = new Set([
  "highlight.create",
  "note.create",
  "note.update",
  "marginNote.keep",
  "answer.keep",
  "answer.update",
]);

export function unsentWork(entries: OfflineMutation[], articleId: string) {
  return entries.filter(
    (entry) => entry.articleId === articleId && READER_WORK.has(entry.type),
  ).length;
}

export function forgetArticleInOutbox(
  { entries, ids }: OfflineOutboxState,
  articleId: string,
): OfflineOutboxState {
  return {
    entries: entries.filter((entry) => entry.articleId !== articleId),
    ids,
  };
}

export function compactOutbox(
  existing: OfflineMutation[],
  incoming: OfflineMutation,
): OfflineMutation[] {
  if (incoming.type === "highlight.setColor") {
    const createIndex = existing.findIndex(
      (item) =>
        item.type === "highlight.create" &&
        !mayBeSaved(item) &&
        offlineTempId("highlight", item.clientKey) === incoming.highlightId,
    );
    if (createIndex !== -1) {
      const target = existing[createIndex];
      if (target && target.type === "highlight.create") {
        const next = [...existing];
        next[createIndex] = { ...target, color: incoming.color };
        return next;
      }
    }
    const existingColorIndex = existing.findIndex(
      (item) =>
        item.type === "highlight.setColor" &&
        item.highlightId === incoming.highlightId,
    );
    if (existingColorIndex !== -1) {
      const next = [...existing];
      next[existingColorIndex] = incoming;
      return next;
    }
  }

  if (incoming.type === "highlight.remove") {
    const createIndex = existing.findIndex(
      (item) =>
        item.type === "highlight.create" &&
        !mayBeSaved(item) &&
        offlineTempId("highlight", item.clientKey) === incoming.highlightId,
    );
    if (createIndex !== -1) {
      return existing.filter(
        (item) =>
          !(
            (item.type === "highlight.create" &&
              offlineTempId("highlight", item.clientKey) ===
                incoming.highlightId) ||
            (item.type === "highlight.setColor" &&
              item.highlightId === incoming.highlightId)
          ),
      );
    }
    const filtered = existing.filter(
      (item) =>
        !(
          (item.type === "highlight.setColor" ||
            item.type === "highlight.remove") &&
          item.highlightId === incoming.highlightId
        ),
    );
    return [...filtered, incoming];
  }

  if (incoming.type === "note.update") {
    const createIndex = existing.findIndex(
      (item) =>
        item.type === "note.create" &&
        !mayBeSaved(item) &&
        offlineTempId("note", item.clientKey) === incoming.noteId,
    );
    if (createIndex !== -1) {
      const target = existing[createIndex];
      if (target && target.type === "note.create") {
        const next = [...existing];
        next[createIndex] = {
          ...target,
          content: incoming.content,
          contentPlain: incoming.contentPlain,
        };
        return next;
      }
    }
    const existingUpdateIndex = existing.findIndex(
      (item) => item.type === "note.update" && item.noteId === incoming.noteId,
    );
    if (existingUpdateIndex !== -1) {
      const next = [...existing];
      next[existingUpdateIndex] = incoming;
      return next;
    }
  }

  if (incoming.type === "note.remove") {
    const createIndex = existing.findIndex(
      (item) =>
        item.type === "note.create" &&
        !mayBeSaved(item) &&
        offlineTempId("note", item.clientKey) === incoming.noteId,
    );
    if (createIndex !== -1) {
      return existing.filter(
        (item) =>
          !(
            (item.type === "note.create" &&
              offlineTempId("note", item.clientKey) === incoming.noteId) ||
            (item.type === "note.update" && item.noteId === incoming.noteId)
          ),
      );
    }
    const filtered = existing.filter(
      (item) =>
        !(
          (item.type === "note.update" || item.type === "note.remove") &&
          item.noteId === incoming.noteId
        ),
    );
    return [...filtered, incoming];
  }

  if (incoming.type === "answer.update") {
    const create = existing.find(
      (item) =>
        item.type === "answer.keep" &&
        item.readerId === incoming.readerId &&
        !mayBeSaved(item) &&
        createdTempId(item) === incoming.threadId,
    );
    if (create?.type === "answer.keep") {
      const answer = {
        ...create.answer,
        turns: incoming.turns,
        model: incoming.model,
      };
      return existing.map((item) =>
        item === create ? { ...create, answer } : item,
      );
    }
    const others = existing.filter(
      (item) =>
        item.type !== "answer.update" ||
        item.readerId !== incoming.readerId ||
        item.threadId !== incoming.threadId ||
        mayBeSaved(item),
    );
    return [...others, incoming];
  }

  if (incoming.type === "answer.remove") {
    const others = existing.filter(
      (item) =>
        !(
          (item.type === "answer.remove" || item.type === "answer.update") &&
          item.readerId === incoming.readerId &&
          item.threadId === incoming.threadId
        ),
    );
    const unsent = others.filter(
      (item) =>
        !(
          (item.type === "marginNote.keep" || item.type === "answer.keep") &&
          item.readerId === incoming.readerId &&
          !mayBeSaved(item) &&
          createdTempId(item) === incoming.threadId
        ),
    );
    return unsent.length < others.length ? unsent : [...others, incoming];
  }

  if (
    incoming.type === "article.finish" ||
    incoming.type === "article.archive" ||
    incoming.type === "article.restore"
  ) {
    const filtered = existing.filter(
      (item) =>
        !(
          (item.type === "article.finish" ||
            item.type === "article.archive" ||
            item.type === "article.restore") &&
          item.articleId === incoming.articleId
        ),
    );
    return [...filtered, incoming];
  }

  if (incoming.type === "book.recordProgress") {
    const existingIndex = existing.findIndex(
      (item) =>
        item.type === "book.recordProgress" &&
        item.articleId === incoming.articleId &&
        item.unitIndex === incoming.unitIndex,
    );
    if (existingIndex !== -1) {
      const prev = existing[existingIndex];
      if (prev && prev.type === "book.recordProgress") {
        if (incoming.scrollPercent <= prev.scrollPercent) return existing;
        const next = [...existing];
        next[existingIndex] = incoming;
        return next;
      }
    }
  }

  return [...existing, incoming];
}

export function mutationTarget(entry: OfflineMutation): string | null {
  if (entry.type === "answer.keep") return entry.answer.legacyId ?? null;
  if (entry.type === "highlight.setColor" || entry.type === "highlight.remove")
    return entry.highlightId;
  if (entry.type === "note.update" || entry.type === "note.remove")
    return entry.noteId;
  if (entry.type === "answer.remove" || entry.type === "answer.update")
    return entry.threadId;
  return null;
}

function createdTempId(entry: OfflineMutation): string | null {
  if (entry.type === "highlight.create")
    return offlineTempId("highlight", entry.clientKey);
  if (entry.type === "note.create")
    return offlineTempId("note", entry.clientKey);
  if (entry.type === "marginNote.keep")
    return offlineTempId("answer", entry.clientKey);
  if (entry.type === "answer.keep" && !entry.answer.legacyId)
    return offlineTempId("answer", entry.answer.answerId);
  return null;
}

function withServerId(
  entry: OfflineMutation,
  ids: Record<string, string>,
): OfflineMutation {
  const target = mutationTarget(entry);
  const serverId = target === null ? undefined : ids[target];
  if (serverId === undefined) return entry;
  if (entry.type === "highlight.setColor" || entry.type === "highlight.remove")
    return { ...entry, highlightId: serverId };
  if (entry.type === "note.update" || entry.type === "note.remove")
    return { ...entry, noteId: serverId };
  if (entry.type === "answer.remove" || entry.type === "answer.update")
    return { ...entry, threadId: serverId };
  return entry;
}

export function enqueueInOutbox(
  { entries, ids }: OfflineOutboxState,
  incoming: OfflineMutation,
): OfflineOutboxState {
  return { entries: compactOutbox(entries, withServerId(incoming, ids)), ids };
}

export function markSending(
  { entries, ids }: OfflineOutboxState,
  entryId: string,
): OfflineOutboxState {
  return {
    entries: entries.map((entry) =>
      entry.id === entryId ? { ...entry, sending: true } : entry,
    ),
    ids,
  };
}

export function settleInOutbox(
  { entries, ids }: OfflineOutboxState,
  sent: OfflineMutation,
  serverId: string | null,
): OfflineOutboxState {
  const tempId = createdTempId(sent);
  const nextIds =
    tempId !== null && serverId !== null ? { ...ids, [tempId]: serverId } : ids;
  return {
    entries: entries
      .filter((entry) => entry.id !== sent.id)
      .map((entry) => withServerId(entry, nextIds)),
    ids: nextIds,
  };
}

export function retryInOutbox(
  { entries, ids }: OfflineOutboxState,
  entryId: string,
  lastError: string,
  blocked?: true,
): OfflineOutboxState {
  return {
    entries: entries
      .map((entry) =>
        entry.id === entryId
          ? {
              ...entry,
              sending: undefined,
              attempts: entry.attempts + 1,
              lastError,
              blocked,
            }
          : entry,
      )
      .reduce<OfflineMutation[]>(compactOutbox, []),
    ids,
  };
}

export function rejectInOutbox(
  state: OfflineOutboxState,
  rejected: OfflineMutation,
  lastError: string,
): OfflineOutboxState {
  const hasWords =
    rejected.type === "note.create" || rejected.type === "note.update";
  if (hasWords) return retryInOutbox(state, rejected.id, lastError, true);
  const tempId = createdTempId(rejected);
  return {
    entries: state.entries.filter(
      (entry) =>
        entry.id !== rejected.id &&
        (tempId === null || mutationTarget(entry) !== tempId),
    ),
    ids: state.ids,
  };
}

export function applyHighlightOverlay<T extends OfflineHighlight>(
  base: T[],
  outbox: readonly OfflineMutation[],
  articleId: string,
  unitIndex: number | undefined,
): T[] {
  const relevant = outbox.filter(
    (entry) =>
      (entry.type === "highlight.create" ||
        entry.type === "highlight.setColor" ||
        entry.type === "highlight.remove") &&
      sameScope(entry.articleId, entry.unitIndex, articleId, unitIndex),
  );
  if (relevant.length === 0) return base;
  const byId = new Map<string, T>();
  for (const item of base) byId.set(item._id, { ...item });

  for (const entry of relevant) {
    if (entry.type === "highlight.create") {
      const tempId = offlineTempId("highlight", entry.clientKey);
      byId.set(tempId, {
        _id: tempId,
        articleId: entry.articleId,
        kind: entry.kind,
        color: entry.color,
        text: entry.text,
        paragraphIndex: entry.paragraphIndex,
        occurrence: entry.occurrence,
        unitIndex: entry.unitIndex,
        createdAt: entry.createdAt,
      } as T);
    } else if (entry.type === "highlight.setColor") {
      const target = byId.get(entry.highlightId);
      if (target)
        byId.set(entry.highlightId, { ...target, color: entry.color });
    } else if (entry.type === "highlight.remove") {
      byId.delete(entry.highlightId);
    }
  }

  return [...byId.values()];
}

export function applyNoteOverlay<
  T extends Pick<
    OfflineNote,
    | "_id"
    | "articleId"
    | "selectedText"
    | "selectedStartOffset"
    | "selectedEndOffset"
    | "unitIndex"
    | "annotationId"
    | "prompt"
    | "contentPlain"
    | "createdAt"
    | "updatedAt"
  >,
>(
  base: T[],
  outbox: readonly OfflineMutation[],
  articleId: string,
  unitIndex: number | undefined,
): T[] {
  const relevant = outbox.filter(
    (entry) =>
      (entry.type === "note.create" ||
        entry.type === "note.update" ||
        entry.type === "note.remove") &&
      sameScope(entry.articleId, entry.unitIndex, articleId, unitIndex),
  );
  if (relevant.length === 0) return base;
  const byId = new Map<string, T>();
  for (const item of base) byId.set(item._id, { ...item });

  for (const entry of relevant) {
    if (entry.type === "note.create") {
      const tempId = offlineTempId("note", entry.clientKey);
      byId.set(tempId, {
        _id: tempId,
        articleId: entry.articleId,
        selectedText: entry.selectedText,
        selectedStartOffset: entry.selectedStartOffset,
        selectedEndOffset: entry.selectedEndOffset,
        unitIndex: entry.unitIndex,
        annotationId: entry.annotationId,
        prompt: entry.prompt,
        contentPlain: previewText(entry.contentPlain),
        bodyDeferred: true,
        createdAt: entry.createdAt,
        updatedAt: entry.createdAt,
      } as unknown as T);
    } else if (entry.type === "note.update") {
      const target = byId.get(entry.noteId);
      if (target) {
        byId.set(entry.noteId, {
          ...target,
          contentPlain: previewText(entry.contentPlain),
          updatedAt: entry.createdAt,
        });
      }
    } else if (entry.type === "note.remove") {
      byId.delete(entry.noteId);
    }
  }

  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function pendingAnswer(
  outbox: readonly OfflineMutation[],
  threadId: string,
  articleId: string,
  unitIndex?: number,
) {
  return outbox.findLast(
    (entry) =>
      (entry.type === "answer.keep" ||
        entry.type === "answer.update" ||
        entry.type === "answer.remove") &&
      (entry.type === "answer.keep"
        ? (entry.answer.legacyId ?? createdTempId(entry))
        : entry.threadId) === threadId &&
      sameScope(entry.articleId, entry.unitIndex, articleId, unitIndex),
  );
}

function transcript(
  turns: OfflineThread["turns"],
  model: string | undefined,
  updatedAt: number,
) {
  return {
    turns,
    model,
    updatedAt,
    preview: previewText(
      turns.find((turn) => turn.role === "assistant")?.content ?? "",
    ),
    turnCount: turns.length,
    questionCount: 1 + turns.filter((turn) => turn.role === "user").length,
  };
}

export function threadPreview(
  thread: OfflineThread | ThreadPreview,
): ThreadPreview {
  if (!("turns" in thread)) return thread;
  return {
    mode: thread.mode,
    selection: thread.selection,
    preview: thread.preview,
    turnCount: thread.turnCount,
    questionCount: thread.questionCount,
    legacyCopies: thread.legacyCopies,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    _id: thread._id as Id<"companionThreads">,
    articleId: thread.articleId as Id<"articles">,
    annotation: thread.annotation
      ? { ...thread.annotation, id: thread.annotation.id as Id<"annotations"> }
      : undefined,
    question: thread.question,
    paragraphIndex: thread.paragraphIndex,
    occurrence: thread.occurrence,
    unitIndex: thread.unitIndex,
    answerId: thread.answerId,
    keptAt: thread.keptAt,
  };
}

export function applyThreadOverlay<T extends OfflineThread | ThreadPreview>(
  base: T[],
  outbox: readonly OfflineMutation[],
  articleId: string,
  unitIndex: number | undefined,
): (T | OfflineThread)[] {
  const relevant = outbox.filter(
    (entry) =>
      (entry.type === "marginNote.keep" ||
        entry.type === "answer.keep" ||
        entry.type === "answer.update" ||
        entry.type === "answer.remove") &&
      sameScope(entry.articleId, entry.unitIndex, articleId, unitIndex),
  );
  if (relevant.length === 0) return base;
  let threads: (T | OfflineThread)[] = [...base];
  const keptNotes = new Map<string, string>();
  for (const entry of relevant) {
    if (entry.type === "answer.remove") {
      const annotationId = keptNotes.get(entry.threadId);
      threads = threads.filter(
        (thread) =>
          thread._id !== entry.threadId &&
          (annotationId === undefined ||
            thread.annotation?.id !== annotationId),
      );
    } else if (entry.type === "answer.update") {
      threads = threads.map((thread) =>
        thread._id === entry.threadId
          ? {
              ...thread,
              ...transcript(entry.turns, entry.model, entry.createdAt),
            }
          : thread,
      );
    } else {
      let kept: OfflineThread;
      if (entry.type === "answer.keep") {
        const { answer, createdAt } = entry;
        const id = answer.legacyId ?? offlineTempId("answer", answer.answerId);
        threads = threads.filter(
          (thread) => thread._id !== id && thread.answerId !== answer.answerId,
        );
        kept = {
          ...answer,
          ...transcript(answer.turns, answer.model, createdAt),
          _id: id,
          articleId: entry.articleId,
          unitIndex: entry.unitIndex,
          createdAt,
          keptAt: createdAt,
          legacyCopies: [],
        };
      } else if (entry.type === "marginNote.keep") {
        const tempId = offlineTempId("answer", entry.clientKey);
        keptNotes.set(tempId, entry.annotationId);
        if (
          threads.some((thread) => thread.annotation?.id === entry.annotationId)
        )
          continue;
        kept = {
          _id: tempId,
          articleId: entry.articleId,
          unitIndex: entry.unitIndex,
          mode: "explain",
          annotation: {
            id: entry.annotationId,
            type: entry.kind,
            fallacyName: entry.fallacyName,
          },
          selection: entry.selection,
          paragraphIndex: entry.paragraphIndex,
          preview: previewText(entry.content),
          turnCount: 1,
          questionCount: 1,
          legacyCopies: [],
          keptAt: entry.createdAt,
          createdAt: entry.createdAt,
          updatedAt: entry.createdAt,
          turns: [{ role: "assistant", content: entry.content }],
        };
      } else continue;
      threads.push(kept);
    }
  }
  return threads;
}

export function resolveOfflineNoteBody(
  noteId: string,
  cachedNotes: readonly OfflineNote[],
  outbox: readonly OfflineMutation[],
): {
  _id: string;
  content: string;
  contentPlain: string;
  legacyOversized: boolean;
} | null {
  let current: {
    _id: string;
    content: string;
    contentPlain: string;
    legacyOversized: boolean;
  } | null = null;

  const cached = cachedNotes.find((note) => note._id === noteId);
  if (cached) {
    current = {
      _id: cached._id,
      content: cached.content,
      contentPlain: cached.fullContentPlain,
      legacyOversized: Boolean(cached.legacyOversized),
    };
  }

  for (const entry of outbox) {
    if (
      entry.type === "note.create" &&
      offlineTempId("note", entry.clientKey) === noteId
    ) {
      current = {
        _id: noteId,
        content: entry.content,
        contentPlain: entry.contentPlain,
        legacyOversized: false,
      };
    } else if (entry.type === "note.update" && entry.noteId === noteId) {
      current = {
        _id: noteId,
        content: entry.content,
        contentPlain: entry.contentPlain,
        legacyOversized: false,
      };
    } else if (entry.type === "note.remove" && entry.noteId === noteId) {
      current = null;
    }
  }

  return current;
}

export function applyArticleFinishOverlay<
  T extends Pick<OfflineArticleData, "_id" | "finishedAt">,
>(article: T, outbox: readonly OfflineMutation[]): T {
  let finishedAt = article.finishedAt;
  for (const entry of outbox) {
    if (entry.articleId !== article._id) continue;
    if (entry.type === "article.finish" || entry.type === "article.archive") {
      finishedAt = entry.finishedAt;
    } else if (entry.type === "article.restore") {
      finishedAt = undefined;
    }
  }
  return finishedAt === article.finishedAt
    ? article
    : { ...article, finishedAt };
}

function advanceBookProgress(
  progress: OfflineBookProgress | null,
  at: {
    unitIndex: number;
    scrollPercent: number;
    paragraphIndex?: number;
    readAt: number;
  },
  unitCount: number,
): OfflineBookProgress {
  const before = progress ?? {
    unit: -1,
    scroll: 0,
    paragraph: undefined,
    finishedThrough: -1,
    nextUnit: 0,
    lastReadAt: at.readAt,
  };
  const next = advanceProgress(
    {
      finishedThrough: before.finishedThrough,
      furthestUnit: before.unit,
      furthestScroll: before.scroll,
    },
    at,
  );
  const moved =
    next.furthestUnit !== before.unit || next.furthestScroll !== before.scroll;
  return {
    unit: next.furthestUnit,
    scroll: next.furthestScroll,
    paragraph: moved ? at.paragraphIndex : before.paragraph,
    finishedThrough: next.finishedThrough,
    nextUnit: Math.min(nextUnitIndex(next), Math.max(0, unitCount - 1)),
    lastReadAt: Math.max(before.lastReadAt ?? 0, at.readAt),
  };
}

export function applyBookProgressOverlay(
  base: OfflineBookProgress | null,
  outbox: readonly OfflineMutation[],
  articleId: string,
  unitCount: number,
): OfflineBookProgress | null {
  let current = base;
  for (const entry of outbox)
    if (entry.type === "book.recordProgress" && entry.articleId === articleId)
      current = advanceBookProgress(
        current,
        { ...entry, readAt: entry.createdAt },
        unitCount,
      );
  return current;
}

export function withReadPlace(
  record: OfflineArticleRecord,
  place: ReadPlace,
): OfflineArticleRecord {
  const { unitIndex, percent, paragraphIndex, readAt } = place;
  if (record.isBook)
    return unitIndex === undefined
      ? record
      : {
          ...record,
          bookProgress: advanceBookProgress(
            record.bookProgress,
            { unitIndex, scrollPercent: percent, paragraphIndex, readAt },
            record.article.bookUnitCount ?? 0,
          ),
        };
  const before = record.resume;
  if (percent <= 0 || (before && before.lastActivityAt >= readAt))
    return record;
  return {
    ...record,
    resume: {
      percent: Math.max(before?.percent ?? 0, percent),
      paragraphIndex: furthestParagraph(
        before && {
          maxScrollPercent: before.percent,
          paragraphIndex: before.paragraphIndex,
        },
        { maxScrollPercent: percent, paragraphIndex },
      ),
      lastActivityAt: readAt,
    },
  };
}
