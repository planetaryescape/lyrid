"use client";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { forgetCheckpoints } from "@/lib/checkpoint-queue";
import { forgetDeskPlace } from "@/lib/desk-memory";
import { createConvexOfflineAdapter } from "./convex-adapter";
import { idbOfflineStore } from "./db";
import { detachedClient } from "./detached-client";
import { syncOfflineImages } from "./images";
import {
  applyBookProgressOverlay,
  enqueueInOutbox,
  forgetArticleInOutbox,
  withReadPlace,
} from "./overlay";
import {
  offlineDownloadsOn,
  onOfflineDownloadsChange,
  saveOfflineDownloads,
} from "./preference";
import {
  flushOfflineOutbox,
  refreshOfflineItem,
  type SyncedPlace,
  syncUnreadLibrary,
} from "./sync";
import type {
  OfflineArticleRecord,
  OfflineBookUnitRecord,
  OfflineMutation,
  OfflineMutationPayload,
  OfflineSession,
  OfflineSyncStatus,
  ReadPlace,
} from "./types";
import { useIsOnline } from "./use-is-online";

export interface OfflineContextValue {
  status: OfflineSyncStatus;
  readerId: string | null;
  outbox: OfflineMutation[];
  articles: OfflineArticleRecord[];
  revision: number;
  enqueueMutation: (
    payload: OfflineMutationPayload,
  ) => Promise<OfflineMutation>;
  triggerSync: (manual?: boolean) => Promise<void>;
  refreshItem: (place: SyncedPlace) => void;
  discardMutation: (id: string) => Promise<void>;
  forgetArticle: (articleId: string) => Promise<void>;
  clearLocalLibrary: () => Promise<void>;
  setDownloadsOn: (on: boolean) => Promise<void>;
  rememberPlace: (articleId: string, place: ReadPlace) => void;
  getArticle: (articleId: string) => Promise<OfflineArticleRecord | null>;
  getBookUnit: (
    articleId: string,
    unitIndex: number,
  ) => Promise<OfflineBookUnitRecord | null>;
  refreshLocalCache: () => Promise<void>;
}

const DOWNLOAD_EVERY_MS = 15 * 60_000;
const REFRESH_AFTER_MS = 3_000;

async function withLock(name: string, run: () => Promise<void>) {
  await (navigator.locks ? navigator.locks.request(name, run) : run());
}

const DEFAULT_STATUS: OfflineSyncStatus = {
  isOnline: true,
  isDetached: false,
  isOfflineMode: false,
  downloadsOn: true,
  syncing: false,
  savingImages: false,
  syncedCount: 0,
  totalCount: 0,
  syncedBooks: 0,
  pendingWrites: 0,
  lastSyncedAt: null,
  lastError: null,
};

const OfflineContext = createContext<OfflineContextValue | null>(null);

let downloads: { current: AbortController | null } | null = null;

async function leaveDevice(clear: () => Promise<void>) {
  forgetDeskPlace();
  downloads?.current?.abort();
  const session = await idbOfflineStore.getSession().catch(() => null);
  await clear().catch(() => {
    toast.error(
      "Couldn't remove the downloaded library from this device. Clear this site's data in your browser settings.",
    );
  });
  const result = await authClient.signOut();
  if (result?.error) {
    if (session) await idbOfflineStore.saveSession(session).catch(() => {});
    if (downloads) downloads.current = new AbortController();
  }
  return result;
}

export function signOutAndClearOffline() {
  return leaveDevice(() => idbOfflineStore.clearLibrary());
}

export function deleteAccountOfflineData(readerId: string) {
  forgetCheckpoints(readerId);
  return leaveDevice(() => idbOfflineStore.clearAll(readerId));
}

export function OfflineProvider({
  children,
  client,
  reader,
  offlineMode,
  preloadShell,
}: {
  children: ReactNode;
  client: ConvexReactClient | null;
  reader: OfflineSession | null;
  offlineMode: boolean;
  preloadShell?: () => Promise<unknown>;
}) {
  const isOnline = useIsOnline();
  const [syncing, setSyncing] = useState(false);
  const [savingImages, setSavingImages] = useState(false);
  const [downloadsOn, setDownloadsOnState] = useState(true);
  const [syncedCount, setSyncedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [syncedBooks, setSyncedBooks] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<OfflineMutation[]>([]);
  const [articles, setArticles] = useState<OfflineArticleRecord[]>([]);
  const [revision, setRevision] = useState(0);

  const readerId = reader?.readerId ?? null;
  const downloadInFlight = useRef<{
    run: Promise<void>;
    signal: AbortSignal | undefined;
  } | null>(null);
  const imagesInFlight = useRef<Promise<void>>(Promise.resolve());
  const flushQueue = useRef<Promise<void>>(Promise.resolve());
  const clearing = useRef<Promise<void>>(Promise.resolve());
  const refreshTimers = useRef(new Map<string, number>());
  const abortRef = useRef<AbortController | null>(null);
  const adapter = useMemo(
    () =>
      client && readerId
        ? createConvexOfflineAdapter(client, readerId, preloadShell)
        : null,
    [client, readerId, preloadShell],
  );
  const canSync = Boolean(readerId && adapter && !offlineMode && isOnline);

  const refreshLocalCache = useCallback(async () => {
    if (!readerId) {
      setOutbox([]);
      setArticles([]);
      return;
    }
    const [storedArticles, storedOutbox, meta] = await Promise.all([
      idbOfflineStore.listArticleCards(),
      idbOfflineStore.listOutbox(),
      idbOfflineStore.getMeta(),
    ]);
    const ownArticles = storedArticles.filter(
      (record) => record.readerId === readerId,
    );
    const ownOutbox = storedOutbox.filter(
      (entry) => entry.readerId === readerId,
    );
    setArticles(ownArticles);
    setOutbox(ownOutbox);
    if (meta && meta.readerId === readerId) {
      setSyncedCount(meta.syncedCount);
      setTotalCount(meta.totalCount);
      setSyncedBooks(meta.syncedBooks);
      setLastSyncedAt(meta.lastSyncedAt);
    } else {
      setSyncedCount(ownArticles.length);
      setTotalCount(ownArticles.length);
      setSyncedBooks(ownArticles.filter((record) => record.isBook).length);
    }
    setRevision((value) => value + 1);
  }, [readerId]);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    downloads = abortRef;
    const timers = refreshTimers.current;
    return () => {
      if (downloads === abortRef) downloads = null;
      controller.abort();
      abortRef.current?.abort();
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!reader) return;
    let cancelled = false;
    void (async () => {
      const previous = await idbOfflineStore.getSession();
      if (previous && previous.readerId !== reader.readerId) {
        await idbOfflineStore.clearLibrary();
      }
      if (!offlineMode) {
        await idbOfflineStore.saveSession(reader);
      }
      if (!cancelled) await refreshLocalCache();
    })();
    return () => {
      cancelled = true;
    };
  }, [reader, offlineMode, refreshLocalCache]);

  const flush = useCallback(() => {
    const run = async () => {
      if (!canSync || !adapter || !readerId) return;
      const signal = abortRef.current?.signal;
      const pending = await idbOfflineStore.listOutbox();
      const own = pending.filter((entry) => entry.readerId === readerId);
      if (!own.some((entry) => !entry.blocked)) return;
      await withLock("marginalia-offline-flush", async () => {
        const result = await flushOfflineOutbox(
          idbOfflineStore,
          adapter,
          readerId,
          { signal, onOutbox: setOutbox },
        );
        setLastError(result.error);
        for (const place of result.touched)
          await refreshOfflineItem(
            idbOfflineStore,
            adapter,
            readerId,
            place,
            signal,
          ).catch(() => {});
        if (result.touched.length > 0 && !signal?.aborted)
          await refreshLocalCache();
      });
    };
    const next = flushQueue.current.then(run).catch(() => {});
    flushQueue.current = next;
    return next;
  }, [adapter, canSync, readerId, refreshLocalCache]);
  const latestFlush = useRef(flush);
  useEffect(() => {
    latestFlush.current = flush;
  }, [flush]);

  const saveImages = useCallback(() => {
    const run = async () => {
      if (!canSync || !adapter || !readerId) return;
      const signal = abortRef.current?.signal;
      await withLock("marginalia-offline-images", async () => {
        const meta = await idbOfflineStore.getMeta();
        if (signal?.aborted || meta?.readerId !== readerId) return;
        if (!meta.imagesPending) return;
        setSavingImages(true);
        try {
          const { finished } = await syncOfflineImages(
            idbOfflineStore,
            adapter.imageCache(),
            readerId,
            { signal },
          );
          const latest = await idbOfflineStore.getMeta();
          if (
            finished &&
            !signal?.aborted &&
            latest?.lastSyncedAt === meta.lastSyncedAt
          )
            await idbOfflineStore.saveMeta({ ...meta, imagesPending: false });
        } finally {
          setSavingImages(false);
        }
      });
    };
    const next = imagesInFlight.current.then(run).catch(() => {});
    imagesInFlight.current = next;
    return next;
  }, [adapter, canSync, readerId]);

  const download = useCallback(
    (manual: boolean) => {
      if (!canSync || !adapter || !readerId || !offlineDownloadsOn())
        return Promise.resolve();
      const current = downloadInFlight.current;
      if (current && !current.signal?.aborted) return current.run;
      const signal = abortRef.current?.signal;
      const run = withLock("marginalia-offline-download", async () => {
        const meta = await idbOfflineStore.getMeta();
        const recent =
          meta?.readerId === readerId &&
          Date.now() - (meta.lastSyncedAt ?? 0) < DOWNLOAD_EVERY_MS;
        if (signal?.aborted || (recent && !manual)) return;
        setSyncing(true);
        try {
          const result = await syncUnreadLibrary(
            idbOfflineStore,
            adapter,
            readerId,
            {
              signal,
              onProgress: (progress) => {
                setSyncedCount(progress.syncedCount);
                setTotalCount(progress.totalCount);
                setSyncedBooks(progress.syncedBooks);
              },
            },
          );
          if (signal?.aborted) return;
          if (result.failedCount > 0)
            setLastError(
              `${result.failedCount} ${result.failedCount === 1 ? "item" : "items"} didn't download. They'll be retried.`,
            );
          await refreshLocalCache();
        } finally {
          setSyncing(false);
        }
      })
        .catch(() => {
          if (!signal?.aborted)
            setLastError("Your library didn't finish downloading.");
        })
        .finally(() => {
          if (downloadInFlight.current?.run === run)
            downloadInFlight.current = null;
        });
      downloadInFlight.current = { run, signal };
      return run;
    },
    [adapter, canSync, readerId, refreshLocalCache],
  );

  const triggerSync = useCallback(
    async (manual = false) => {
      if (manual) setLastError(null);
      await flush();
      let pending: Promise<void> | undefined;
      while (pending !== clearing.current) {
        pending = clearing.current;
        await pending;
      }
      await download(manual);
      void saveImages();
    },
    [flush, download, saveImages],
  );

  const refreshItem = useCallback(
    (place: SyncedPlace) => {
      if (!canSync || !adapter || !readerId) return;
      const signal = abortRef.current?.signal;
      const key = `${place.articleId}:${place.unitIndex ?? ""}`;
      window.clearTimeout(refreshTimers.current.get(key));
      refreshTimers.current.set(
        key,
        window.setTimeout(() => {
          refreshTimers.current.delete(key);
          if (signal?.aborted) return;
          void refreshOfflineItem(
            idbOfflineStore,
            adapter,
            readerId,
            place,
            signal,
          )
            .then(() => setRevision((value) => value + 1))
            .catch(() => {});
        }, REFRESH_AFTER_MS),
      );
    },
    [adapter, canSync, readerId],
  );

  useEffect(() => {
    if (!canSync) return;
    const timer = window.setTimeout(() => {
      void triggerSync();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [canSync, triggerSync]);

  useEffect(() => {
    if (!canSync) return;
    const onVisible = () => {
      if (!document.hidden) void triggerSync();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [canSync, triggerSync]);

  const enqueueMutation = useCallback(
    async (payload: OfflineMutationPayload) => {
      if (!readerId) throw new Error("No signed-in reader for offline write.");
      const entry: OfflineMutation = {
        ...payload,
        id: `${Date.now()}-${crypto.randomUUID()}`,
        readerId,
        createdAt: Date.now(),
        attempts: 0,
      };
      const next = await idbOfflineStore.changeOutbox((state) =>
        enqueueInOutbox(state, entry),
      );
      setOutbox(next.filter((item) => item.readerId === readerId));
      setRevision((value) => value + 1);
      void latestFlush.current();
      return entry;
    },
    [readerId],
  );

  const discardMutation = useCallback(
    async (id: string) => {
      const next = await idbOfflineStore.changeOutbox(({ entries, ids }) => ({
        entries: entries.filter((entry) => entry.id !== id),
        ids,
      }));
      setOutbox(next.filter((entry) => entry.readerId === readerId));
      setRevision((value) => value + 1);
    },
    [readerId],
  );

  const forgetArticle = useCallback(
    async (articleId: string) => {
      for (const [key, timer] of refreshTimers.current) {
        if (!key.startsWith(`${articleId}:`)) continue;
        window.clearTimeout(timer);
        refreshTimers.current.delete(key);
      }
      const forget = async () => {
        await Promise.allSettled([
          idbOfflineStore.deleteArticle(articleId),
          idbOfflineStore.changeOutbox((state) =>
            forgetArticleInOutbox(state, articleId),
          ),
        ]);
        await refreshLocalCache().catch(() => {});
      };
      const writing = [downloadInFlight.current?.run, flushQueue.current];
      await forget();
      await Promise.allSettled(writing);
      await forget();
    },
    [refreshLocalCache],
  );

  const clearLocalLibrary = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const run = clearing.current.then(async () => {
      try {
        await idbOfflineStore.clearLibrary();
      } catch {
        setLastError("Couldn't clear the copy on this device. Try again.");
        return;
      }
      if (reader && !offlineMode) {
        await idbOfflineStore.saveSession(reader);
      }
      setArticles([]);
      setSyncedCount(0);
      setTotalCount(0);
      setSyncedBooks(0);
      setLastSyncedAt(null);
      setLastError(null);
      setRevision((value) => value + 1);
    });
    clearing.current = run.catch(() => {});
    return run;
  }, [reader, offlineMode]);

  const setDownloadsOn = useCallback(
    async (on: boolean) => {
      try {
        saveOfflineDownloads(on);
      } catch {
        setLastError("Couldn't save this setting on this device. Try again.");
        return;
      }
      setDownloadsOnState(on);
      if (on) await triggerSync(true);
      else await clearLocalLibrary();
    },
    [clearLocalLibrary, triggerSync],
  );

  const latestDownloadsChange = useRef<(on: boolean) => void>(() => {});
  useEffect(() => {
    latestDownloadsChange.current = (on) => {
      setDownloadsOnState(on);
      if (on) void triggerSync();
      else void clearLocalLibrary();
    };
  }, [clearLocalLibrary, triggerSync]);
  useEffect(() => {
    setDownloadsOnState(offlineDownloadsOn());
    return onOfflineDownloadsChange((on) => latestDownloadsChange.current(on));
  }, []);

  const rememberPlace = useCallback(
    (articleId: string, place: ReadPlace) => {
      if (!readerId) return;
      void idbOfflineStore
        .updateArticle(readerId, articleId, (record) =>
          withReadPlace(record, place),
        )
        .catch(() => {});
    },
    [readerId],
  );

  useEffect(() => {
    if (!isOnline) void refreshLocalCache().catch(() => {});
  }, [isOnline, refreshLocalCache]);

  const getArticle = useCallback(
    async (articleId: string) => {
      if (!readerId) return null;
      const record = await idbOfflineStore.getArticle(articleId);
      return record && record.readerId === readerId ? record : null;
    },
    [readerId],
  );

  const getBookUnit = useCallback(
    async (articleId: string, unitIndex: number) => {
      if (!readerId) return null;
      const unit = await idbOfflineStore.getBookUnit(articleId, unitIndex);
      return unit && unit.readerId === readerId ? unit : null;
    },
    [readerId],
  );

  const status = useMemo<OfflineSyncStatus>(
    () => ({
      isOnline,
      isOfflineMode: offlineMode || !isOnline,
      isDetached: offlineMode,
      downloadsOn,
      syncing,
      savingImages,
      syncedCount,
      totalCount,
      syncedBooks,
      pendingWrites: outbox.filter((entry) => !entry.blocked).length,
      lastSyncedAt,
      lastError,
    }),
    [
      isOnline,
      offlineMode,
      downloadsOn,
      syncing,
      savingImages,
      syncedCount,
      totalCount,
      syncedBooks,
      outbox,
      lastSyncedAt,
      lastError,
    ],
  );

  const value = useMemo<OfflineContextValue>(
    () => ({
      status,
      readerId,
      outbox,
      articles,
      revision,
      enqueueMutation,
      triggerSync,
      refreshItem,
      discardMutation,
      forgetArticle,
      clearLocalLibrary,
      setDownloadsOn,
      rememberPlace,
      getArticle,
      getBookUnit,
      refreshLocalCache,
    }),
    [
      status,
      readerId,
      outbox,
      articles,
      revision,
      enqueueMutation,
      triggerSync,
      refreshItem,
      discardMutation,
      forgetArticle,
      clearLocalLibrary,
      setDownloadsOn,
      rememberPlace,
      getArticle,
      getBookUnit,
      refreshLocalCache,
    ],
  );

  return (
    <OfflineContext.Provider value={value}>
      {client ? (
        <ConvexProvider client={offlineMode ? detachedClient : client}>
          {children}
        </ConvexProvider>
      ) : (
        children
      )}
    </OfflineContext.Provider>
  );
}

const FALLBACK_OFFLINE_CONTEXT: OfflineContextValue = {
  status: DEFAULT_STATUS,
  readerId: null,
  outbox: [],
  articles: [],
  revision: 0,
  enqueueMutation: async () => {
    throw new Error("Offline provider is not mounted.");
  },
  triggerSync: async () => {},
  refreshItem: () => {},
  discardMutation: async () => {},
  forgetArticle: async () => {},
  clearLocalLibrary: async () => {},
  setDownloadsOn: async () => {},
  rememberPlace: () => {},
  getArticle: async () => null,
  getBookUnit: async () => null,
  refreshLocalCache: async () => {},
};

export function useOffline(): OfflineContextValue {
  return useContext(OfflineContext) ?? FALLBACK_OFFLINE_CONTEXT;
}

interface LoadedItem {
  key: string;
  record: OfflineArticleRecord | null;
  unitIndex: number | null;
  unit: OfflineBookUnitRecord | null;
}

export function useOfflineArticle(articleId: string, unitIndex: number | null) {
  const { status, outbox, getArticle, getBookUnit, revision, readerId } =
    useOffline();
  const [loaded, setLoaded] = useState<LoadedItem | null>(null);
  const key = `${readerId}:${articleId}:${unitIndex ?? ""}`;
  const active = status.isOfflineMode;

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision marks a change to the stored copy
  useEffect(() => {
    if (!active) return;
    let stale = false;
    const load = async (): Promise<LoadedItem> => {
      const record = await getArticle(articleId);
      if (!record?.isBook) return { key, record, unitIndex: null, unit: null };
      const opened =
        unitIndex ??
        applyBookProgressOverlay(
          record.bookProgress,
          outbox,
          articleId,
          record.article.bookUnitCount ?? 0,
        )?.nextUnit ??
        0;
      return {
        key,
        record,
        unitIndex: opened,
        unit: await getBookUnit(articleId, opened),
      };
    };
    load()
      .catch(() => ({ key, record: null, unitIndex: null, unit: null }))
      .then((item) => {
        if (!stale) setLoaded(item);
      });
    return () => {
      stale = true;
    };
  }, [active, key, articleId, unitIndex, getArticle, getBookUnit, revision]);

  const current = active && loaded?.key === key ? loaded : null;
  return {
    record: current?.record ?? (current ? null : undefined),
    unitIndex: current?.unitIndex ?? null,
    unit: current?.unit ?? (current ? null : undefined),
  };
}
