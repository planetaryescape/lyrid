import type {
  OfflineArticleData,
  OfflineBookProgress,
  OfflineHighlight,
  OfflineMutation,
  OfflineNote,
  OfflineOutboxState,
} from "./types";

const HIGHLIGHT_TEMP_PREFIX = "offline:highlight:";
const NOTE_TEMP_PREFIX = "offline:note:";

export function offlineTempId(kind: "highlight" | "note", clientKey: string) {
  return `${kind === "highlight" ? HIGHLIGHT_TEMP_PREFIX : NOTE_TEMP_PREFIX}${clientKey}`;
}

export function isOfflineTempId(id: string) {
  return (
    id.startsWith(HIGHLIGHT_TEMP_PREFIX) || id.startsWith(NOTE_TEMP_PREFIX)
  );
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

export function compactOutbox(
  existing: OfflineMutation[],
  incoming: OfflineMutation,
): OfflineMutation[] {
  if (incoming.type === "highlight.setColor") {
    const createIndex = existing.findIndex(
      (item) =>
        item.type === "highlight.create" &&
        !item.sending &&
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
        !item.sending &&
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
        !item.sending &&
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
        !item.sending &&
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
  if (entry.type === "highlight.setColor" || entry.type === "highlight.remove")
    return entry.highlightId;
  if (entry.type === "note.update" || entry.type === "note.remove")
    return entry.noteId;
  return null;
}

function createdTempId(entry: OfflineMutation): string | null {
  if (entry.type === "highlight.create")
    return offlineTempId("highlight", entry.clientKey);
  if (entry.type === "note.create")
    return offlineTempId("note", entry.clientKey);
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
  if (hasWords) {
    const retried = retryInOutbox(state, rejected.id, lastError);
    return {
      entries: retried.entries.map((entry) =>
        entry.id === rejected.id ? { ...entry, blocked: true } : entry,
      ),
      ids: retried.ids,
    };
  }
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

export function applyBookProgressOverlay(
  base: OfflineBookProgress | null,
  outbox: readonly OfflineMutation[],
  articleId: string,
  unitCount: number,
): OfflineBookProgress | null {
  let current = base ? { ...base } : null;
  for (const entry of outbox) {
    if (entry.type !== "book.recordProgress" || entry.articleId !== articleId)
      continue;
    const prev = current ?? {
      unit: -1,
      scroll: 0,
      paragraph: undefined,
      finishedThrough: -1,
      nextUnit: 0,
      lastReadAt: entry.createdAt,
    };
    const isFurtherUnit = entry.unitIndex > prev.unit;
    const isSameFurtherScroll =
      entry.unitIndex === prev.unit && entry.scrollPercent > prev.scroll;
    const finishedThrough =
      entry.scrollPercent >= 90 && entry.unitIndex > prev.finishedThrough
        ? entry.unitIndex
        : prev.finishedThrough;
    const unit = isFurtherUnit ? entry.unitIndex : prev.unit;
    const scroll = isFurtherUnit
      ? entry.scrollPercent
      : isSameFurtherScroll
        ? entry.scrollPercent
        : prev.scroll;
    const paragraph =
      isFurtherUnit || isSameFurtherScroll
        ? entry.paragraphIndex
        : prev.paragraph;
    const nextUnit = Math.min(
      Math.max(0, finishedThrough + 1),
      Math.max(0, unitCount - 1),
    );
    current = {
      unit,
      scroll,
      paragraph,
      finishedThrough,
      nextUnit,
      lastReadAt: Math.max(prev.lastReadAt ?? 0, entry.createdAt),
    };
  }
  return current;
}
