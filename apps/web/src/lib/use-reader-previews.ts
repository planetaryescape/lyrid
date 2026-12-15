"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { usePaginatedQuery } from "convex/react";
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

/** Reader-page seam: skip until article classification and book unit resolve.
 * The first page immediately supplies margin text/anchors, not empty markers.
 * Do not treat the loaded lengths as exact counts when `hasMore` is true. */
export function useReaderPreviews(
  articleId: Id<"articles">,
  unitIndex: number | undefined,
  enabled: boolean,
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

  const effectiveNotes = useMemo(() => {
    const base =
      liveNotes ??
      (status.isOfflineMode && cachedSource
        ? (cachedSource.notes as unknown as typeof notes.results)
        : undefined);
    if (base === undefined) return undefined;
    return applyNoteOverlay(base, outbox, articleId, unitIndex);
  }, [
    liveNotes,
    status.isOfflineMode,
    cachedSource,
    outbox,
    articleId,
    unitIndex,
  ]);

  const effectiveMarks = useMemo(() => {
    const base =
      liveMarks ??
      (status.isOfflineMode && cachedSource
        ? (cachedSource.highlights as unknown as typeof marks.results)
        : undefined);
    if (base === undefined) return undefined;
    return applyHighlightOverlay(base, outbox, articleId, unitIndex);
  }, [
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
