"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOffline, useOfflineArticle } from "./offline/context";
import {
  applyArticleFinishOverlay,
  applyBookProgressOverlay,
} from "./offline/overlay";
import { observeParagraphGeometry } from "./paragraph-geometry";
import { useBibleDisplay } from "./use-bible-display";

/** `?unit=` as a part number counted from 0, or null when absent or not a number. */
export function parseUnit(value: string | null): number | null {
  return value !== null && /^\d{1,5}$/.test(value) ? Number(value) : null;
}

/**
 * The article the reader shows. An ordinary article is returned as it is. A
 * book's row holds no text, so it is returned with the text, length and
 * annotation status of the one part being read; `unitIndex` says which.
 *
 * The part opened by default is the one the desk would offer next, read once:
 * finishing a part moves "next" on, and the page must not jump with it.
 */
export function useReadable(
  articleId: Id<"articles">,
  unitParam: string | null,
) {
  const requested = parseUnit(unitParam);
  const { status, outbox } = useOffline();
  type Bootstrap = NonNullable<
    FunctionReturnType<typeof api.readerBootstrap.get>
  >;
  const [first, setFirst] = useState<{
    id: string;
    unit: number;
    data: Bootstrap;
  } | null>(null);
  const chosen =
    requested ?? (first?.id === articleId ? first.unit : undefined);
  const offline = useOfflineArticle(articleId, chosen ?? null);
  const fetched = useQuery(api.readerBootstrap.get, {
    articleId,
    unitIndex: chosen,
  });

  const offlineBootstrap = useMemo<Bootstrap | null | undefined>(() => {
    if (offline.record === undefined) return undefined;
    if (offline.record === null) return null;
    const record = offline.record;
    if (record.article.bible?.displayVersionId !== undefined) return null;
    const overlaidArticle = applyArticleFinishOverlay(record.article, outbox);
    if (!record.isBook) {
      return {
        article: overlaidArticle,
        feed: record.feed,
        readingTimeZone: record.readingTimeZone,
        isBook: false,
        bookFormat: undefined,
        unitIndex: null,
        unitKey: null,
        unitTitle: null,
        missingUnit: false,
      } as unknown as Bootstrap;
    }
    if (offline.unit === undefined) return undefined;
    const unit = offline.unit;
    return {
      feed: record.feed,
      readingTimeZone: record.readingTimeZone,
      article: unit
        ? {
            ...overlaidArticle,
            content: unit.content,
            contentHtml: unit.contentHtml,
            wordCount: unit.wordCount,
            estimatedReadMinutes: unit.estimatedReadMinutes,
            annotationStatus: unit.annotationStatus,
          }
        : null,
      isBook: true,
      bookFormat: unit ? unit.bookFormat : undefined,
      unitIndex: offline.unitIndex,
      unitKey: unit?.unitKey ?? null,
      unitTitle: unit?.unitTitle ?? null,
      missingUnit: unit === null,
    } as unknown as Bootstrap;
  }, [offline.record, offline.unit, offline.unitIndex, outbox]);

  const liveOrFrozen =
    fetched === undefined && first?.id === articleId && chosen === first.unit
      ? first.data
      : fetched;

  const rawResult =
    liveOrFrozen === undefined && status.isOfflineMode
      ? offlineBootstrap
      : liveOrFrozen;

  const result = useMemo<Bootstrap | null | undefined>(() => {
    if (!rawResult?.article) return rawResult;
    const overlaid = applyArticleFinishOverlay(rawResult.article, outbox);
    if (overlaid === rawResult.article) return rawResult;
    return { ...rawResult, article: overlaid } as Bootstrap;
  }, [rawResult, outbox]);

  // Freeze the default in render as soon as the first text arrives. Progress
  // updates cannot select another part between effects or after finishing it.
  if (result?.isBook && result.unitIndex !== null && first?.id !== articleId)
    setFirst({ id: articleId, unit: result.unitIndex, data: result });
  const isBook = result?.isBook ?? false;
  const book = useQuery(
    api.readerBootstrap.outline,
    isBook ? { articleId } : "skip",
  );
  const furthestLive = useQuery(
    api.readerBootstrap.progress,
    isBook ? { articleId } : "skip",
  );
  const effectiveOutline =
    book?.outline ?? offline.record?.bookOutline ?? undefined;
  const effectiveSummaries =
    book?.summaries ?? offline.record?.bookSummaries ?? undefined;
  const effectiveFurthest = useMemo(() => {
    const base = furthestLive
      ? {
          unit: furthestLive.unit,
          scroll: furthestLive.scroll,
          paragraph: furthestLive.paragraph,
          finishedThrough: -1,
          nextUnit: Math.max(0, furthestLive.unit),
        }
      : (offline.record?.bookProgress ?? null);
    const unitCount = result?.article?.bookUnitCount ?? 0;
    const overlaid = applyBookProgressOverlay(
      base,
      outbox,
      articleId,
      unitCount,
    );
    return overlaid
      ? {
          unit: overlaid.unit,
          scroll: overlaid.scroll,
          paragraph: overlaid.paragraph,
        }
      : undefined;
  }, [
    furthestLive,
    offline.record?.bookProgress,
    outbox,
    articleId,
    result?.article?.bookUnitCount,
  ]);
  const bibleDisplay = useBibleDisplay(result?.article);

  return {
    article: bibleDisplay.article,
    sourceArticle: result?.article,
    feed: result?.feed,
    missingArticle: result === null,
    readingTimeZone: result?.readingTimeZone,
    bibleDisplay,
    scopeReady: Boolean(result?.article),
    isBook,
    bookFormat: result?.bookFormat,
    unitIndex: result?.unitIndex ?? null,
    unitTitle: result?.unitTitle ?? undefined,
    /** Identity of the part whose text is on screen */
    unitKey: result?.unitKey ?? undefined,
    outline: effectiveOutline,
    furthest: effectiveFurthest,
    summaries: effectiveSummaries,
    /** A part that doesn't exist (a stale link): the reader falls back to the first. */
    missingUnit: result?.missingUnit ?? false,
    offlineRecord: offline.record ?? null,
  };
}

/**
 * Tells the server where the reader is in a part: on opening it (which starts
 * the part's margin) and as they get further, in steps of five percent so a
 * scroll doesn't become a write per frame.
 *
 * The position is measured here, from the part's own text, and keyed by the
 * part: after Next the old part's 95% is never recorded against the new one.
 * `unitKey` is the stored unit's identity, set only once its text is the text
 * on screen, and `measure` reads the percentage scrolled from the page.
 */
export function useBookProgress(
  articleId: Id<"articles">,
  unitIndex: number | null,
  unitKey: string | undefined,
  measure: (
    lastBucket: number,
  ) => { percent: number; paragraphIndex?: number } | null,
  containerRef: React.RefObject<HTMLElement | null>,
) {
  const record = useMutation(api.books.recordProgress);
  const { status, enqueueMutation, rememberPlace } = useOffline();
  const rememberRef = useRef(rememberPlace);
  rememberRef.current = rememberPlace;
  const offlineRef = useRef(status.isOfflineMode);
  offlineRef.current = status.isOfflineMode;
  const enqueueRef = useRef(enqueueMutation);
  enqueueRef.current = enqueueMutation;
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useEffect(() => {
    if (unitIndex === null || !unitKey) return;
    let last = -1;
    let cancelled = false;
    const send = () => {
      if (cancelled) return;
      const at = measureRef.current(last);
      // Nothing is recorded until the part's text has been measured
      if (at === null) return;
      const { percent, paragraphIndex } = at;
      const readAt = Date.now();
      const step = Math.min(100, Math.floor(percent / 5) * 5);
      if (step === last) return;
      const sent = last;
      last = step;
      if (offlineRef.current || navigator.onLine === false) {
        void enqueueRef
          .current({
            type: "book.recordProgress",
            articleId,
            unitIndex,
            unitKey,
            scrollPercent: step,
            paragraphIndex,
          })
          .catch(() => {
            if (last === step) last = sent;
          });
        return;
      }
      record({
        articleId,
        unitIndex,
        unitKey,
        scrollPercent: step,
        paragraphIndex,
      })
        .then(() =>
          rememberRef.current(articleId, {
            unitIndex,
            percent: step,
            paragraphIndex,
            readAt,
          }),
        )
        .catch(() => {
          if (navigator.onLine === false) {
            void enqueueRef
              .current({
                type: "book.recordProgress",
                articleId,
                unitIndex,
                unitKey,
                scrollPercent: step,
                paragraphIndex,
              })
              .catch(() => {
                if (last === step) last = sent;
              });
            return;
          }
          // Reading goes on; the next step tries again
          if (last === step) last = sent;
        });
    };
    // After the part's text has been laid out
    const stop = observeParagraphGeometry(containerRef.current, send);
    return () => {
      cancelled = true;
      stop();
    };
  }, [articleId, unitIndex, unitKey, record, containerRef]);
}
