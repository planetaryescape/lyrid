import "../zod-config";
import { articleImageUrls } from "@marginalia/backend/article-images";
import type { ReadingCheckpoint } from "@marginalia/backend/reading-activity";
import { FINAL_REFUSALS, SIGN_IN } from "@marginalia/backend/refusals";
import { ConvexError } from "convex/values";
import { z } from "zod";
import type { AnnotationKind } from "../margin-kinds";
import { bookUnitKey, type OfflineStore } from "./db";
import type { OfflineImageCache } from "./images";
import {
  isOfflineTempId,
  markSending,
  mutationTarget,
  rejectInOutbox,
  retryInOutbox,
  settleInOutbox,
} from "./overlay";
import type {
  OfflineAnnotation,
  OfflineAnswer,
  OfflineArticleData,
  OfflineArticleRecord,
  OfflineArticleResume,
  OfflineBookOutlineItem,
  OfflineBookProgress,
  OfflineBookUnitRecord,
  OfflineFeed,
  OfflineHighlight,
  OfflineLookup,
  OfflineMutation,
  OfflineNote,
  OfflineThread,
  OfflineThreadTurn,
} from "./types";

const STALE_BUNDLE_MS = 7 * 24 * 60 * 60_000;
const MANIFEST_PAGE_SIZE = 25;
const MAX_CONCURRENT_FETCHES = 2;
const MARGINALIA_PAGE_SIZE = 500;
const BOOK_IMAGE_PAGE_SIZE = 200;

export interface ManifestEntry {
  _id: string;
  title: string;
  author?: string;
  url: string;
  source?: string;
  excerpt?: string;
  estimatedReadMinutes?: number;
  wordCount?: number;
  uploadedFileName?: string;
  annotationStatus: OfflineArticleData["annotationStatus"];
  isBook: boolean;
  bookUnitCount?: number;
  createdAt: number;
  finishedAt?: number;
  resume: OfflineArticleResume | null;
  bookProgress: OfflineBookProgress | null;
  contentVersion: string;
}

export interface ManifestPage {
  page: ManifestEntry[];
  isDone: boolean;
  continueCursor: string;
  readingTimeZone?: string;
}

export interface OfflineMarginalia {
  annotations: OfflineAnnotation[];
  highlights: OfflineHighlight[];
  notes: OfflineNote[];
  threads: OfflineThread[];
}

export type MarginaliaKind = keyof OfflineMarginalia;

export interface Page<T> {
  page: T[];
  isDone: boolean;
  continueCursor: string;
}

export interface ArticleBundleResponse extends OfflineMarginalia {
  article: OfflineArticleData;
  feed: OfflineFeed | null;
  readingTimeZone?: string;
  isBook: boolean;
  bookOutline: OfflineBookOutlineItem[] | null;
  bookSummaries: (string | null)[] | null;
  bookProgress: OfflineBookProgress | null;
  imageUrls: string[];
  imagesComplete: boolean;
  unitRevisions: { unitIndex: number; revision: number }[];
  resume: OfflineArticleResume | null;
  isLoved: boolean;
  summary: unknown | null;
  reflection: unknown | null;
  marginaliaComplete: boolean;
}

export interface BookUnitBundleResponse extends OfflineMarginalia {
  articleId: string;
  unitIndex: number;
  unitKey: string;
  unitTitle: string;
  chapter?: string;
  bookFormat: "pdf" | "epub";
  content: string;
  contentHtml: string;
  wordCount: number;
  estimatedReadMinutes: number;
  annotationStatus: OfflineArticleData["annotationStatus"];
  revision: number;
  marginaliaComplete: boolean;
}

export interface OfflineSyncAdapter {
  fetchManifestPage(
    cursor: string | null,
    numItems: number,
  ): Promise<ManifestPage>;
  fetchArticleBundle(articleId: string): Promise<ArticleBundleResponse | null>;
  fetchBookUnitBundle(
    articleId: string,
    unitIndex: number,
  ): Promise<BookUnitBundleResponse | null>;
  fetchMarginaliaPage<K extends MarginaliaKind>(args: {
    articleId: string;
    unitIndex: number | undefined;
    kind: K;
    cursor: string | null;
    numItems: number;
  }): Promise<Page<OfflineMarginalia[K][number]>>;
  fetchBookImagePage(
    articleId: string,
    cursor: string | null,
    numItems: number,
  ): Promise<Page<string>>;
  createHighlight(args: {
    articleId: string;
    kind: "highlight" | "underline";
    color: string;
    text: string;
    occurrence?: number;
    paragraphIndex?: number;
    unitIndex?: number;
    clientKey: string;
  }): Promise<string>;
  setHighlightColor(args: {
    highlightId: string;
    color: string;
  }): Promise<void>;
  removeHighlight(args: { highlightId: string }): Promise<void>;
  createNote(args: {
    articleId: string;
    selectedText: string;
    selectedStartOffset?: number;
    selectedEndOffset?: number;
    unitIndex?: number;
    annotationId?: string;
    prompt?: string;
    content: string;
    contentPlain: string;
    clientKey: string;
  }): Promise<string>;
  updateNote(args: {
    noteId: string;
    content: string;
    contentPlain: string;
  }): Promise<void>;
  removeNote(args: { noteId: string }): Promise<void>;
  keepMarginNote(args: {
    annotationId: string;
    paragraphIndex?: number;
    copy: {
      articleId: string;
      unitIndex?: number;
      type: AnnotationKind;
      fallacyName?: string;
      selection: string;
      content: string;
    };
  }): Promise<string>;
  keepAnswer(
    args: OfflineAnswer & { articleId: string; unitIndex?: number },
  ): Promise<string>;
  updateAnswer(args: {
    threadId: string;
    turns: OfflineThreadTurn[];
    model?: string;
  }): Promise<void>;
  recordLookup(
    args: OfflineLookup & { articleId: string; unitIndex?: number },
  ): Promise<void>;
  removeAnswer(args: { threadId: string }): Promise<void>;
  archiveArticle(args: { articleId: string }): Promise<void>;
  restoreArticle(args: {
    articleId: string;
    expectedFinishedAt?: number;
  }): Promise<void>;
  sendCheckpoint(checkpoint: ReadingCheckpoint): Promise<void>;
  recordBookProgress(args: {
    articleId: string;
    unitIndex: number;
    unitKey?: string;
    scrollPercent: number;
    paragraphIndex?: number;
  }): Promise<void>;
  drainCheckpoints(): Promise<void>;
  imageCache(): OfflineImageCache;
  warmShellRoutes?(): Promise<void>;
}

const CHANGES_WAITING = "Some changes haven't synced yet. They'll be retried.";

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const refusalMark = z.union([
  z.string(),
  z.object({ code: z.string() }).transform(({ code }) => code),
]);

function refusalOf(error: unknown) {
  if (!(error instanceof ConvexError)) return null;
  const parsed = refusalMark.safeParse(error.data);
  return parsed.success ? parsed.data : null;
}

async function sendMutation(
  adapter: OfflineSyncAdapter,
  entry: OfflineMutation,
): Promise<string | null> {
  switch (entry.type) {
    case "highlight.create":
      return adapter.createHighlight({
        articleId: entry.articleId,
        kind: entry.kind,
        color: entry.color,
        text: entry.text,
        occurrence: entry.occurrence,
        paragraphIndex: entry.paragraphIndex,
        unitIndex: entry.unitIndex,
        clientKey: entry.clientKey,
      });
    case "highlight.setColor":
      await adapter.setHighlightColor({
        highlightId: entry.highlightId,
        color: entry.color,
      });
      return null;
    case "highlight.remove":
      await adapter.removeHighlight({ highlightId: entry.highlightId });
      return null;
    case "note.create":
      return adapter.createNote({
        articleId: entry.articleId,
        selectedText: entry.selectedText,
        selectedStartOffset: entry.selectedStartOffset,
        selectedEndOffset: entry.selectedEndOffset,
        unitIndex: entry.unitIndex,
        annotationId: entry.annotationId,
        prompt: entry.prompt,
        content: entry.content,
        contentPlain: entry.contentPlain,
        clientKey: entry.clientKey,
      });
    case "note.update":
      await adapter.updateNote({
        noteId: entry.noteId,
        content: entry.content,
        contentPlain: entry.contentPlain,
      });
      return null;
    case "note.remove":
      await adapter.removeNote({ noteId: entry.noteId });
      return null;
    case "marginNote.keep":
      return adapter.keepMarginNote({
        annotationId: entry.annotationId,
        paragraphIndex: entry.paragraphIndex,
        copy: {
          articleId: entry.articleId,
          unitIndex: entry.unitIndex,
          type: entry.kind,
          fallacyName: entry.fallacyName,
          selection: entry.selection,
          content: entry.content,
        },
      });
    case "answer.keep":
      return adapter.keepAnswer({
        ...entry.answer,
        articleId: entry.articleId,
        unitIndex: entry.unitIndex,
      });
    case "answer.update":
      await adapter.updateAnswer({
        threadId: entry.threadId,
        turns: entry.turns,
        model: entry.model,
      });
      return null;
    case "lookup.record":
      await adapter.recordLookup({
        ...entry.lookup,
        articleId: entry.articleId,
        unitIndex: entry.unitIndex,
      });
      return null;
    case "answer.remove":
      await adapter.removeAnswer({ threadId: entry.threadId });
      return null;
    case "article.archive":
      await adapter.archiveArticle({ articleId: entry.articleId });
      return null;
    case "article.restore":
      await adapter.restoreArticle({
        articleId: entry.articleId,
        expectedFinishedAt: entry.expectedFinishedAt,
      });
      return null;
    case "article.finish":
      for (const checkpoint of entry.checkpoints)
        await adapter.sendCheckpoint(checkpoint);
      return null;
    case "book.recordProgress":
      await adapter.recordBookProgress({
        articleId: entry.articleId,
        unitIndex: entry.unitIndex,
        unitKey: entry.unitKey,
        scrollPercent: entry.scrollPercent,
        paragraphIndex: entry.paragraphIndex,
      });
      return null;
  }
}

export interface SyncedPlace {
  articleId: string;
  unitIndex: number | undefined;
}

export async function flushOfflineOutbox(
  store: OfflineStore,
  adapter: OfflineSyncAdapter,
  readerId: string,
  options: {
    signal?: AbortSignal;
    onOutbox?: (entries: OfflineMutation[]) => void;
  } = {},
): Promise<{
  remaining: OfflineMutation[];
  synced: number;
  touched: SyncedPlace[];
  error: string | null;
}> {
  await adapter.drainCheckpoints().catch(() => {});
  const own = (entries: OfflineMutation[]) =>
    entries.filter((entry) => entry.readerId === readerId);
  const publish = (entries: OfflineMutation[]) => {
    remaining = own(entries);
    options.onOutbox?.(remaining);
  };
  let remaining = own(await store.listOutbox());
  const tried = new Set<string>();
  const touched = new Map<string, SyncedPlace>();
  let synced = 0;
  let error: string | null = null;

  while (!options.signal?.aborted) {
    const next = remaining.find(
      (entry) => !entry.blocked && !tried.has(entry.id),
    );
    if (!next) break;
    tried.add(next.id);
    const target = mutationTarget(next);
    if (target !== null && isOfflineTempId(target)) continue;

    remaining = own(
      await store.changeOutbox((state) => markSending(state, next.id)),
    );
    const entry = remaining.find((item) => item.id === next.id);
    if (!entry) continue;
    try {
      const serverId = await sendMutation(adapter, entry);
      publish(
        await store.changeOutbox((state) =>
          settleInOutbox(state, entry, serverId),
        ),
      );
      synced += 1;
      const unitIndex = "unitIndex" in entry ? entry.unitIndex : undefined;
      touched.set(`${entry.articleId}:${unitIndex ?? ""}`, {
        articleId: entry.articleId,
        unitIndex,
      });
    } catch (failure) {
      const message = messageOf(failure);
      const refusal = refusalOf(failure);
      const permanent = refusal !== null && FINAL_REFUSALS.has(refusal);
      publish(
        await store.changeOutbox((state) =>
          permanent
            ? rejectInOutbox(state, entry, message)
            : retryInOutbox(state, entry.id, message),
        ),
      );
      if (!permanent) error = CHANGES_WAITING;
      if (refusal === SIGN_IN) break;
    }
  }

  return { remaining, synced, touched: [...touched.values()], error };
}

async function everyPage<T>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  signal: AbortSignal | undefined,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  while (true) {
    signal?.throwIfAborted();
    const { page, isDone, continueCursor }: Page<T> = await fetchPage(cursor);
    rows.push(...page);
    if (isDone) return rows;
    cursor = continueCursor;
  }
}

async function wholeMarginalia(
  adapter: OfflineSyncAdapter,
  articleId: string,
  unitIndex: number | undefined,
  bundle: OfflineMarginalia & { marginaliaComplete: boolean },
  signal: AbortSignal | undefined,
): Promise<OfflineMarginalia> {
  const { annotations, highlights, notes, threads } = bundle;
  if (bundle.marginaliaComplete)
    return { annotations, highlights, notes, threads };
  const every = <K extends MarginaliaKind>(kind: K) =>
    everyPage<OfflineMarginalia[K][number]>(
      (cursor) =>
        adapter.fetchMarginaliaPage({
          articleId,
          unitIndex,
          kind,
          cursor,
          numItems: MARGINALIA_PAGE_SIZE,
        }),
      signal,
    );
  return {
    annotations: await every("annotations"),
    highlights: await every("highlights"),
    notes: await every("notes"),
    threads: await every("threads"),
  };
}

async function wholeImageUrls(
  adapter: OfflineSyncAdapter,
  articleId: string,
  bundle: ArticleBundleResponse,
  signal: AbortSignal | undefined,
) {
  if (!bundle.isBook) return articleImageUrls(bundle.article.contentHtml ?? "");
  if (bundle.imagesComplete) return bundle.imageUrls;
  return everyPage(
    (cursor) =>
      adapter.fetchBookImagePage(articleId, cursor, BOOK_IMAGE_PAGE_SIZE),
    signal,
  );
}

type StoredPlace = Pick<OfflineArticleRecord, "resume" | "bookProgress">;

function newerPlace(
  device: StoredPlace | null | undefined,
  server: StoredPlace,
): StoredPlace {
  return {
    resume:
      (device?.resume?.lastActivityAt ?? 0) >
      (server.resume?.lastActivityAt ?? 0)
        ? (device?.resume ?? null)
        : server.resume,
    bookProgress:
      (device?.bookProgress?.lastReadAt ?? 0) >
      (server.bookProgress?.lastReadAt ?? 0)
        ? (device?.bookProgress ?? null)
        : server.bookProgress,
  };
}

const samePlace = (a: StoredPlace, b: StoredPlace) =>
  JSON.stringify([a.resume, a.bookProgress]) ===
  JSON.stringify([b.resume, b.bookProgress]);

async function downloadArticle(
  adapter: OfflineSyncAdapter,
  articleId: string,
  bundle: ArticleBundleResponse,
  signal: AbortSignal | undefined,
) {
  const [marginalia, imageUrls] = await Promise.all([
    wholeMarginalia(adapter, articleId, undefined, bundle, signal),
    wholeImageUrls(adapter, articleId, bundle, signal),
  ]);
  return {
    article: bundle.article,
    feed: bundle.feed,
    isBook: bundle.isBook,
    bookOutline: bundle.bookOutline,
    bookSummaries: bundle.bookSummaries,
    bookProgress: bundle.bookProgress,
    imageUrls,
    resume: bundle.resume,
    isLoved: bundle.isLoved,
    summary: bundle.summary,
    reflection: bundle.reflection,
    ...marginalia,
  };
}

async function downloadUnit(
  adapter: OfflineSyncAdapter,
  readerId: string,
  articleId: string,
  unitIndex: number,
  syncedAt: number,
  signal: AbortSignal | undefined,
): Promise<OfflineBookUnitRecord | null> {
  const bundle = await adapter.fetchBookUnitBundle(articleId, unitIndex);
  if (!bundle) return null;
  return {
    id: bookUnitKey(articleId, unitIndex),
    readerId,
    articleId,
    unitIndex,
    unitKey: bundle.unitKey,
    unitTitle: bundle.unitTitle,
    chapter: bundle.chapter,
    bookFormat: bundle.bookFormat,
    content: bundle.content,
    contentHtml: bundle.contentHtml,
    wordCount: bundle.wordCount,
    estimatedReadMinutes: bundle.estimatedReadMinutes,
    annotationStatus: bundle.annotationStatus,
    revision: bundle.revision,
    ...(await wholeMarginalia(adapter, articleId, unitIndex, bundle, signal)),
    syncedAt,
  };
}

export async function refreshOfflineItem(
  store: OfflineStore,
  adapter: OfflineSyncAdapter,
  readerId: string,
  { articleId, unitIndex }: SyncedPlace,
  signal?: AbortSignal,
): Promise<void> {
  const existing = await store.getArticle(articleId);
  if (!existing || existing.readerId !== readerId) return;
  const [bundle, unit] = await Promise.all([
    adapter.fetchArticleBundle(articleId),
    existing.isBook && unitIndex !== undefined
      ? downloadUnit(
          adapter,
          readerId,
          articleId,
          unitIndex,
          Date.now(),
          signal,
        )
      : null,
  ]);
  const fields = bundle
    ? await downloadArticle(adapter, articleId, bundle, signal)
    : null;
  if (signal?.aborted) return;
  if (unit) await store.putBookUnit(unit);
  if (signal?.aborted || !fields) return;
  await store.updateArticle(readerId, articleId, (record) => ({
    ...record,
    ...fields,
    ...newerPlace(record, fields),
  }));
}

function downloadRank(entry: ManifestEntry) {
  const started = entry.isBook
    ? (entry.bookProgress?.unit ?? -1) >= 0
    : (entry.resume?.percent ?? 0) > 0;
  if (started) return 0;
  return entry.isBook ? 2 : 1;
}

export interface SyncProgressUpdate {
  syncedCount: number;
  totalCount: number;
  syncedBooks: number;
  readingTimeZone?: string;
}

export async function syncUnreadLibrary(
  store: OfflineStore,
  adapter: OfflineSyncAdapter,
  readerId: string,
  options: {
    now?: number;
    signal?: AbortSignal;
    onProgress?: (update: SyncProgressUpdate) => void;
  } = {},
): Promise<{
  syncedCount: number;
  totalCount: number;
  syncedBooks: number;
  failedCount: number;
  readingTimeZone?: string;
}> {
  const now = options.now ?? Date.now();
  const manifestEntries: ManifestEntry[] = [];
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  let readingTimeZone: string | undefined;

  while (true) {
    if (options.signal?.aborted) break;
    const page = await adapter.fetchManifestPage(cursor, MANIFEST_PAGE_SIZE);
    if (page.readingTimeZone && !readingTimeZone) {
      readingTimeZone = page.readingTimeZone;
    }
    for (const entry of page.page) {
      if (!seenIds.has(entry._id)) {
        seenIds.add(entry._id);
        manifestEntries.push(entry);
      }
    }
    if (page.isDone || !page.continueCursor) break;
    cursor = page.continueCursor;
  }

  if (options.signal?.aborted)
    return {
      syncedCount: 0,
      totalCount: 0,
      syncedBooks: 0,
      failedCount: 0,
      readingTimeZone,
    };

  const existingArticles = await store.listArticleCards();
  const existingById = new Map<string, OfflineArticleRecord>();
  for (const record of existingArticles) {
    if (record.readerId !== readerId) {
      await store.deleteArticle(record.articleId);
    } else {
      existingById.set(record.articleId, record);
    }
  }

  const outbox = await store.listOutbox();
  const protectedIds = new Set(outbox.map((entry) => entry.articleId));

  for (const record of existingById.values()) {
    if (!seenIds.has(record.articleId) && !protectedIds.has(record.articleId)) {
      await store.deleteArticle(record.articleId);
      existingById.delete(record.articleId);
    }
  }

  const totalCount = manifestEntries.length;
  let syncedCount = 0;
  let syncedBooks = 0;

  const toFetch: ManifestEntry[] = [];
  const placesOnly: ManifestEntry[] = [];
  for (const entry of manifestEntries) {
    const existing = existingById.get(entry._id);
    const complete =
      !entry.isBook ||
      (await store.countBookUnits(entry._id)) >= (entry.bookUnitCount ?? 0);
    if (
      existing &&
      complete &&
      existing.manifestVersion === entry.contentVersion &&
      now - existing.syncedAt < STALE_BUNDLE_MS
    ) {
      syncedCount += 1;
      if (entry.isBook) syncedBooks += 1;
      placesOnly.push(entry);
    } else toFetch.push(entry);
  }
  for (const entry of placesOnly) {
    if (options.signal?.aborted) break;
    const before = existingById.get(entry._id);
    if (before && samePlace(before, newerPlace(before, entry))) continue;
    await store.updateArticle(readerId, entry._id, (record) => ({
      ...record,
      ...newerPlace(record, entry),
    }));
  }
  toFetch.sort((a, b) => downloadRank(a) - downloadRank(b));

  const report = () =>
    options.onProgress?.({
      syncedCount,
      totalCount,
      syncedBooks,
      readingTimeZone,
    });
  report();

  const syncBookUnits = async (
    articleId: string,
    bundle: ArticleBundleResponse,
  ) => {
    const revisions = new Map(
      bundle.unitRevisions.map(({ unitIndex, revision }) => [
        unitIndex,
        revision,
      ]),
    );
    const unitCount = bundle.article.bookUnitCount ?? 0;
    for (let unitIndex = 0; unitIndex < unitCount; unitIndex += 1) {
      if (options.signal?.aborted) return;
      const cached = await store.getBookUnit(articleId, unitIndex);
      if (
        cached?.readerId === readerId &&
        cached.revision === (revisions.get(unitIndex) ?? 0) &&
        now - cached.syncedAt < STALE_BUNDLE_MS
      )
        continue;
      const unit = await downloadUnit(
        adapter,
        readerId,
        articleId,
        unitIndex,
        now,
        options.signal,
      );
      if (!unit) throw new Error("A part of this book didn't download.");
      if (options.signal?.aborted) return;
      await store.putBookUnit(unit);
    }
  };

  const syncOne = async (entry: ManifestEntry) => {
    const bundle = await adapter.fetchArticleBundle(entry._id);
    if (!bundle) return;
    const fields = await downloadArticle(
      adapter,
      entry._id,
      bundle,
      options.signal,
    );
    if (bundle.isBook) await syncBookUnits(entry._id, bundle);
    if (options.signal?.aborted) return;
    const downloaded = {
      ...fields,
      articleId: entry._id,
      readerId,
      manifestVersion: entry.contentVersion,
      source: entry.source,
      excerpt: entry.excerpt,
      createdAt: entry.createdAt,
      syncedAt: now,
      readingTimeZone: bundle.readingTimeZone ?? readingTimeZone,
    };
    await store.putArticle(downloaded, (stored) => ({
      ...downloaded,
      ...newerPlace(stored, fields),
    }));
    syncedCount += 1;
    if (bundle.isBook) syncedBooks += 1;
    report();
  };

  let failedCount = 0;
  const worker = async () => {
    while (!options.signal?.aborted) {
      const entry = toFetch.shift();
      if (!entry) return;
      await syncOne(entry).catch(() => {
        failedCount += 1;
      });
    }
  };
  await Promise.all(Array.from({ length: MAX_CONCURRENT_FETCHES }, worker));

  if (!options.signal?.aborted) {
    await store.saveMeta({
      readerId,
      lastSyncedAt: now,
      syncedCount,
      totalCount,
      syncedBooks,
      imagesPending: true,
      readingTimeZone,
    });
    void adapter.warmShellRoutes?.().catch(() => {});
  }

  return { syncedCount, totalCount, syncedBooks, failedCount, readingTimeZone };
}
