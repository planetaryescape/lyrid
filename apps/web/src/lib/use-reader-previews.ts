"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { usePaginatedQuery, useQuery } from "convex/react";
import { useEffect, useMemo } from "react";
import { useOffline, useOfflineArticle } from "./offline/context";
import {
  applyHighlightOverlay,
  applyNoteOverlay,
  applyThreadOverlay,
  threadPreview,
} from "./offline/overlay";
import type { OfflineThread } from "./offline/types";
import type { ThreadPreview } from "./reader-previews";

type Positioned = { _id: string; articleId: string; unitIndex?: number };

function missingLink(
  id: string | null,
  rows: Positioned[] | undefined,
  enabled: boolean,
): id is string {
  return Boolean(enabled && id && !rows?.some((row) => row._id === id));
}

function includeLink<T extends Positioned>(
  rows: T[],
  linked: T | null | undefined,
  articleId: string,
  unitIndex: number | undefined,
) {
  if (
    !linked ||
    linked.articleId !== articleId ||
    linked.unitIndex !== unitIndex
  )
    return rows;
  return rows.some((row) => row._id === linked._id) ? rows : [linked, ...rows];
}

/** Reader-page seam: skip until article classification and book unit resolve.
 * The first page immediately supplies margin text/anchors, not empty markers.
 * Do not treat the loaded lengths as exact counts when `hasMore` is true. */
export function useReaderPreviews(
  articleId: Id<"articles">,
  unitIndex: number | undefined,
  enabled: boolean,
  noteId: string | null,
  markId: string | null,
) {
  const { status, outbox, refreshItem } = useOffline();
  const offline = useOfflineArticle(articleId, unitIndex ?? null);
  const args = enabled ? { articleId, unitIndex } : "skip";
  const annotations = usePaginatedQuery(
    api.annotations.listPresentationByArticle,
    args,
    { initialNumItems: 50 },
  );
  const notes = usePaginatedQuery(api.userNotes.listPreviewsByArticle, args, {
    initialNumItems: 25,
  });
  const threads = usePaginatedQuery(
    api.companionThreads.listPreviewsByArticle,
    args,
    { initialNumItems: 25 },
  );
  const marks = usePaginatedQuery(
    api.highlights.listPresentationByArticle,
    args,
    { initialNumItems: 50 },
  );

  const cachedSource = useMemo(() => {
    if (!offline.record) return null;
    if (offline.record.isBook) return offline.unit ?? null;
    return offline.record;
  }, [offline.record, offline.unit]);

  const liveAnnotations =
    annotations.status === "LoadingFirstPage" ? undefined : annotations.results;
  const liveNotes =
    notes.status === "LoadingFirstPage" ? undefined : notes.results;
  const liveThreads =
    threads.status === "LoadingFirstPage" ? undefined : threads.results;
  const liveMarks =
    marks.status === "LoadingFirstPage" ? undefined : marks.results;

  const effectiveAnnotations =
    liveAnnotations ??
    (status.isOfflineMode && cachedSource
      ? (cachedSource.annotations as typeof annotations.results)
      : undefined);

  const effectiveThreads = useMemo(() => {
    const base =
      liveThreads ??
      (status.isOfflineMode && cachedSource ? cachedSource.threads : undefined);
    if (base === undefined) return undefined;
    return applyThreadOverlay<OfflineThread | ThreadPreview>(
      base,
      outbox,
      articleId,
      unitIndex,
    ).map(threadPreview);
  }, [
    liveThreads,
    status.isOfflineMode,
    cachedSource,
    outbox,
    articleId,
    unitIndex,
  ]);

  const linkedNote = useQuery(
    api.userNotes.getPreviewById,
    missingLink(noteId, liveNotes, enabled) ? { noteId } : "skip",
  );
  const effectiveNotes = useMemo(() => {
    const base =
      liveNotes ??
      (status.isOfflineMode && cachedSource
        ? (cachedSource.notes as unknown as typeof notes.results)
        : undefined);
    if (base === undefined) return undefined;
    const rows = includeLink(base, linkedNote, articleId, unitIndex);
    return applyNoteOverlay(rows, outbox, articleId, unitIndex);
  }, [
    linkedNote,
    liveNotes,
    status.isOfflineMode,
    cachedSource,
    outbox,
    articleId,
    unitIndex,
  ]);

  const highlightId =
    effectiveNotes?.find((n) => n._id === noteId)?.highlightId ?? markId;
  const linkedMark = useQuery(
    api.highlights.getPresentationById,
    missingLink(highlightId, liveMarks, enabled) ? { highlightId } : "skip",
  );
  const effectiveMarks = useMemo(() => {
    const base =
      liveMarks ??
      (status.isOfflineMode && cachedSource
        ? (cachedSource.highlights as unknown as typeof marks.results)
        : undefined);
    if (base === undefined) return undefined;
    const rows = includeLink(base, linkedMark, articleId, unitIndex);
    return applyHighlightOverlay(rows, outbox, articleId, unitIndex);
  }, [
    linkedMark,
    liveMarks,
    status.isOfflineMode,
    cachedSource,
    outbox,
    articleId,
    unitIndex,
  ]);

  const collections = [annotations, notes, threads, marks];
  const loaded = !collections.some(
    (collection) => collection.status === "LoadingFirstPage",
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: each live change refreshes the copy kept on this device
  useEffect(() => {
    if (!loaded) return;
    refreshItem({ articleId, unitIndex });
    return () => refreshItem({ articleId, unitIndex });
  }, [
    loaded,
    articleId,
    unitIndex,
    refreshItem,
    annotations.results,
    notes.results,
    threads.results,
    marks.results,
  ]);
  return {
    annotations: effectiveAnnotations,
    notes: effectiveNotes,
    threads: effectiveThreads,
    marks: effectiveMarks,
    hasMore: collections.some(
      (collection) =>
        collection.status === "CanLoadMore" ||
        collection.status === "LoadingMore",
    ),
    loadingMore: collections.some(
      (collection) => collection.status === "LoadingMore",
    ),
    loadMore: () => {
      for (const collection of collections)
        if (collection.status === "CanLoadMore") collection.loadMore(25);
    },
  };
}
