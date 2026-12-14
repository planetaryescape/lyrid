import type { ReadingCheckpoint } from "@marginalia/backend/reading-activity";
import { bookUnitKey, OFFLINE_IMAGES_CACHE, type OfflineStore } from "./db";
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
  OfflineArticleData,
  OfflineArticleRecord,
  OfflineArticleResume,
  OfflineBookOutlineItem,
  OfflineBookProgress,
  OfflineBookUnitRecord,
  OfflineFeed,
  OfflineHighlight,
  OfflineMutation,
  OfflineNote,
  OfflineThread,
} from "./types";

const STALE_BUNDLE_MS = 7 * 24 * 60 * 60_000;
const MANIFEST_PAGE_SIZE = 25;
const MAX_CONCURRENT_FETCHES = 2;
const IMAGE_TIMEOUT_MS = 30_000;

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
  version: string;
}

export interface ManifestPage {
  page: ManifestEntry[];
  isDone: boolean;
  continueCursor: string;
  readingTimeZone?: string;
}

export interface ArticleBundleResponse {
  article: OfflineArticleData;
  feed: OfflineFeed | null;
  readingTimeZone?: string;
  isBook: boolean;
  bookOutline: OfflineBookOutlineItem[] | null;
  bookSummaries: (string | null)[] | null;
  bookProgress: OfflineBookProgress | null;
  imageUrls: string[];
  resume: OfflineArticleResume | null;
  isLoved: boolean;
  summary: unknown | null;
  reflection: unknown | null;
  annotations: OfflineAnnotation[];
  highlights: OfflineHighlight[];
  notes: OfflineNote[];
  threads: OfflineThread[];
}

export interface BookUnitBundleResponse {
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
  annotations: OfflineAnnotation[];
  highlights: OfflineHighlight[];
  notes: OfflineNote[];
  threads: OfflineThread[];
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
  cacheImageUrls?(urls: string[], signal?: AbortSignal): Promise<void>;
  warmShellRoutes?(): Promise<void>;
}

const CHANGES_WAITING = "Some changes haven't synced yet. They'll be retried.";

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isPermanentFailure(message: string) {
  const text = message.toLowerCase();
  return (
    text.includes("not found") ||
    text.includes("has changed") ||
    text.includes("status changed") ||
    text.includes("that part isn't in this book")
  );
}

function isSignedOutFailure(message: string) {
  return message.includes("Sign in to your private reader");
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
      const permanent = isPermanentFailure(message);
      publish(
        await store.changeOutbox((state) =>
          permanent
            ? rejectInOutbox(state, entry, message)
            : retryInOutbox(state, entry.id, message),
        ),
      );
      if (!permanent) error = CHANGES_WAITING;
      if (isSignedOutFailure(message)) break;
    }
  }

  return { remaining, synced, touched: [...touched.values()], error };
}

export async function defaultCacheImageUrls(
  urls: string[],
  signal?: AbortSignal,
) {
  if (typeof caches === "undefined" || urls.length === 0) return;
  try {
    const cache = await caches.open(OFFLINE_IMAGES_CACHE);
    for (const url of urls) {
      if (signal?.aborted) return;
      const existing = await cache.match(url);
      if (existing) continue;
      try {
        const response = await fetch(url, {
          mode: "cors",
          signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
        });
        if (response.ok && !signal?.aborted) await cache.put(url, response);
      } catch {}
    }
  } catch {}
}

function bundleFields(bundle: ArticleBundleResponse) {
  return {
    article: bundle.article,
    feed: bundle.feed,
    isBook: bundle.isBook,
    bookOutline: bundle.bookOutline,
    bookSummaries: bundle.bookSummaries,
    bookProgress: bundle.bookProgress,
    imageUrls: bundle.imageUrls,
    resume: bundle.resume,
    isLoved: bundle.isLoved,
    summary: bundle.summary,
    reflection: bundle.reflection,
    annotations: bundle.annotations,
    highlights: bundle.highlights,
    notes: bundle.notes,
    threads: bundle.threads,
  };
}

function unitRecord(
  bundle: BookUnitBundleResponse,
  articleId: string,
  readerId: string,
  syncedAt: number,
): OfflineBookUnitRecord {
  return {
    id: bookUnitKey(articleId, bundle.unitIndex),
    readerId,
    articleId,
    unitIndex: bundle.unitIndex,
    unitKey: bundle.unitKey,
    unitTitle: bundle.unitTitle,
    chapter: bundle.chapter,
    bookFormat: bundle.bookFormat,
    content: bundle.content,
    contentHtml: bundle.contentHtml,
    wordCount: bundle.wordCount,
    estimatedReadMinutes: bundle.estimatedReadMinutes,
    annotationStatus: bundle.annotationStatus,
    annotations: bundle.annotations,
    highlights: bundle.highlights,
    notes: bundle.notes,
    threads: bundle.threads,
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
      ? adapter.fetchBookUnitBundle(articleId, unitIndex)
      : null,
  ]);
  if (signal?.aborted) return;
  if (unit)
    await store.putBookUnit(unitRecord(unit, articleId, readerId, Date.now()));
  if (signal?.aborted) return;
  if (bundle) await store.putArticle({ ...existing, ...bundleFields(bundle) });
}

function unitsReadBetween(
  before: OfflineBookProgress | null | undefined,
  after: OfflineBookProgress | null,
) {
  const places = [before, after].flatMap((progress) =>
    progress ? [progress.unit, progress.nextUnit] : [],
  );
  if (places.length === 0) return { first: 0, last: 1 };
  return { first: Math.min(...places), last: Math.max(...places) + 1 };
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
  for (const entry of manifestEntries) {
    const existing = existingById.get(entry._id);
    const complete =
      !entry.isBook ||
      (await store.countBookUnits(entry._id)) >= (entry.bookUnitCount ?? 0);
    if (
      existing &&
      complete &&
      existing.manifestVersion === entry.version &&
      now - existing.syncedAt < STALE_BUNDLE_MS
    ) {
      syncedCount += 1;
      if (entry.isBook) syncedBooks += 1;
    } else toFetch.push(entry);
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
    entry: ManifestEntry,
    bundle: ArticleBundleResponse,
  ) => {
    const before = existingById.get(entry._id);
    const sameBook =
      before !== undefined &&
      JSON.stringify(before.bookOutline) === JSON.stringify(bundle.bookOutline);
    const read = unitsReadBetween(before?.bookProgress, bundle.bookProgress);
    const unitCount = bundle.article.bookUnitCount ?? 0;
    for (let unitIndex = 0; unitIndex < unitCount; unitIndex += 1) {
      if (options.signal?.aborted) return;
      const cached = await store.getBookUnit(entry._id, unitIndex);
      const fresh =
        cached !== null &&
        cached.readerId === readerId &&
        sameBook &&
        (unitIndex < read.first || unitIndex > read.last) &&
        now - cached.syncedAt < STALE_BUNDLE_MS;
      if (fresh) continue;
      const unit = await adapter.fetchBookUnitBundle(entry._id, unitIndex);
      if (!unit) throw new Error("A part of this book didn't download.");
      if (options.signal?.aborted) return;
      await store.putBookUnit(unitRecord(unit, entry._id, readerId, now));
    }
    if (options.signal?.aborted) return;
    await (adapter.cacheImageUrls ?? defaultCacheImageUrls)(
      bundle.imageUrls,
      options.signal,
    );
  };

  const syncOne = async (entry: ManifestEntry) => {
    const bundle = await adapter.fetchArticleBundle(entry._id);
    if (!bundle) return;
    if (bundle.isBook) await syncBookUnits(entry, bundle);
    if (options.signal?.aborted) return;
    await store.putArticle({
      ...bundleFields(bundle),
      articleId: entry._id,
      readerId,
      manifestVersion: entry.version,
      source: entry.source,
      excerpt: entry.excerpt,
      createdAt: entry.createdAt,
      syncedAt: now,
      readingTimeZone: bundle.readingTimeZone ?? readingTimeZone,
    });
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
      readingTimeZone,
    });
    void adapter.warmShellRoutes?.().catch(() => {});
  }

  return { syncedCount, totalCount, syncedBooks, failedCount, readingTimeZone };
}
