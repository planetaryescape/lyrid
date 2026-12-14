import type { ImageLedger } from "./images";
import type {
  OfflineArticleRecord,
  OfflineBookUnitRecord,
  OfflineMeta,
  OfflineMutation,
  OfflineOutboxState,
  OfflineSession,
} from "./types";

const DB_NAME = "marginalia-offline-v1";
const DB_VERSION = 1;
const SESSION_HINT_KEY = "marginalia:offline-session-v1";
export const OFFLINE_IMAGES_CACHE = "marginalia-offline-images-v1";

const STORE_META = "meta";
const STORE_ARTICLES = "articles";
const STORE_BOOK_UNITS = "bookUnits";
const STORE_OUTBOX = "outbox";
const SERVER_IDS_KEY = "serverIds";
const IMAGES_KEY = "images";

export interface OfflineStore {
  getSession(): Promise<OfflineSession | null>;
  saveSession(session: OfflineSession): Promise<void>;
  getMeta(): Promise<OfflineMeta | null>;
  saveMeta(meta: OfflineMeta): Promise<void>;
  getArticle(articleId: string): Promise<OfflineArticleRecord | null>;
  listArticleCards(): Promise<OfflineArticleRecord[]>;
  putArticle(
    record: OfflineArticleRecord,
    merge?: (stored: OfflineArticleRecord) => OfflineArticleRecord,
  ): Promise<void>;
  updateArticle(
    readerId: string,
    articleId: string,
    change: (record: OfflineArticleRecord) => OfflineArticleRecord,
  ): Promise<void>;
  deleteArticle(articleId: string): Promise<void>;
  getBookUnit(
    articleId: string,
    unitIndex: number,
  ): Promise<OfflineBookUnitRecord | null>;
  countBookUnits(articleId: string): Promise<number>;
  putBookUnit(record: OfflineBookUnitRecord): Promise<void>;
  getImageLedger(readerId: string): Promise<ImageLedger | null>;
  saveImageLedger(ledger: ImageLedger): Promise<void>;
  listOutbox(): Promise<OfflineMutation[]>;
  changeOutbox(
    change: (state: OfflineOutboxState) => OfflineOutboxState,
  ): Promise<OfflineMutation[]>;
  clearLibrary(): Promise<void>;
  clearAll(readerId: string): Promise<void>;
}

export function readOfflineSessionHint(): OfflineSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSession>;
    if (
      typeof parsed.readerId !== "string" ||
      typeof parsed.isOwner !== "boolean" ||
      typeof parsed.lastVerifiedAt !== "number"
    )
      return null;
    return {
      readerId: parsed.readerId,
      isOwner: parsed.isOwner,
      email: typeof parsed.email === "string" ? parsed.email : undefined,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      lastVerifiedAt: parsed.lastVerifiedAt,
    };
  } catch {
    return null;
  }
}

export function writeOfflineSessionHint(session: OfflineSession | null) {
  if (typeof window === "undefined") return;
  try {
    if (!session) window.localStorage.removeItem(SESSION_HINT_KEY);
    else window.localStorage.setItem(SESSION_HINT_KEY, JSON.stringify(session));
  } catch {}
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_ARTICLES)) {
          db.createObjectStore(STORE_ARTICLES, { keyPath: "articleId" });
        }
        if (!db.objectStoreNames.contains(STORE_BOOK_UNITS)) {
          const store = db.createObjectStore(STORE_BOOK_UNITS, {
            keyPath: "id",
          });
          store.createIndex("by_articleId", "articleId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

async function writableDb() {
  const db = await openOfflineDb();
  if (!db) throw new Error("This device can't open its offline storage.");
  return db;
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
}

async function saveWhileSignedIn(
  storeName: string,
  readerId: string,
  value: (store: IDBObjectStore) => Promise<object>,
) {
  const db = await writableDb();
  const tx = db.transaction([STORE_META, storeName], "readwrite");
  const done = transactionDone(tx);
  const session = (await requestPromise(
    tx.objectStore(STORE_META).get("session"),
  )) as { key: string; value: OfflineSession } | undefined;
  const signedIn = session?.value.readerId === readerId;
  if (signedIn) {
    const store = tx.objectStore(storeName);
    store.put(await value(store));
  }
  await done;
  if (!signedIn) throw new Error("This reader signed out on this device.");
}

export function bookUnitKey(articleId: string, unitIndex: number) {
  return `${articleId}:${unitIndex}`;
}

function inOrder(entries: OfflineMutation[]) {
  return entries.sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

export function articleCard(
  record: OfflineArticleRecord,
): OfflineArticleRecord {
  return {
    ...record,
    article: {
      ...record.article,
      content: undefined,
      contentHtml: undefined,
    },
    bookSummaries: null,
    summary: null,
    reflection: null,
    annotations: [],
    highlights: [],
    notes: [],
    threads: [],
  };
}

async function clearOfflineCaches() {
  writeOfflineSessionHint(null);
  if (typeof caches !== "undefined") {
    try {
      await caches.delete(OFFLINE_IMAGES_CACHE);
    } catch {}
  }
  if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
    try {
      navigator.serviceWorker.controller.postMessage({
        type: "CLEAR_USER_CACHES",
      });
    } catch {}
  }
}

export const idbOfflineStore: OfflineStore = {
  async getSession() {
    const db = await openOfflineDb();
    if (!db) return readOfflineSessionHint();
    const tx = db.transaction(STORE_META, "readonly");
    const row = (await requestPromise(
      tx.objectStore(STORE_META).get("session"),
    )) as { key: string; value: OfflineSession } | undefined;
    return row?.value ?? readOfflineSessionHint();
  },

  async saveSession(session) {
    writeOfflineSessionHint(session);
    const db = await openOfflineDb();
    if (!db) return;
    const tx = db.transaction(STORE_META, "readwrite");
    tx.objectStore(STORE_META).put({ key: "session", value: session });
    await transactionDone(tx);
  },

  async getMeta() {
    const db = await openOfflineDb();
    if (!db) return null;
    const tx = db.transaction(STORE_META, "readonly");
    const row = (await requestPromise(
      tx.objectStore(STORE_META).get("sync"),
    )) as { key: string; value: OfflineMeta } | undefined;
    return row?.value ?? null;
  },

  async saveMeta(meta) {
    await saveWhileSignedIn(STORE_META, meta.readerId, async () => ({
      key: "sync",
      value: meta,
    }));
  },

  async getArticle(articleId) {
    const db = await openOfflineDb();
    if (!db) return null;
    const tx = db.transaction(STORE_ARTICLES, "readonly");
    const row = (await requestPromise(
      tx.objectStore(STORE_ARTICLES).get(articleId),
    )) as OfflineArticleRecord | undefined;
    return row ?? null;
  },

  async listArticleCards() {
    const db = await openOfflineDb();
    if (!db) return [];
    const request = db
      .transaction(STORE_ARTICLES, "readonly")
      .objectStore(STORE_ARTICLES)
      .openCursor();
    const cards = await new Promise<OfflineArticleRecord[]>(
      (resolve, reject) => {
        const found: OfflineArticleRecord[] = [];
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve(found);
          found.push(articleCard(cursor.value as OfflineArticleRecord));
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
      },
    );
    return cards.sort((a, b) => b.createdAt - a.createdAt);
  },

  async putArticle(record, merge) {
    await saveWhileSignedIn(STORE_ARTICLES, record.readerId, async (store) => {
      if (!merge) return record;
      const stored = (await requestPromise(store.get(record.articleId))) as
        | OfflineArticleRecord
        | undefined;
      return stored?.readerId === record.readerId ? merge(stored) : record;
    });
  },

  async updateArticle(readerId, articleId, change) {
    const db = await openOfflineDb();
    if (!db) return;
    const tx = db.transaction(STORE_ARTICLES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_ARTICLES);
    const record = (await requestPromise(store.get(articleId))) as
      | OfflineArticleRecord
      | undefined;
    if (record?.readerId === readerId) {
      const next = change(record);
      if (next !== record) store.put(next);
    }
    await done;
  },

  async deleteArticle(articleId) {
    const db = await writableDb();
    const tx = db.transaction([STORE_ARTICLES, STORE_BOOK_UNITS], "readwrite");
    tx.objectStore(STORE_ARTICLES).delete(articleId);
    const index = tx.objectStore(STORE_BOOK_UNITS).index("by_articleId");
    const keys = await requestPromise(index.getAllKeys(articleId));
    for (const key of keys) tx.objectStore(STORE_BOOK_UNITS).delete(key);
    await transactionDone(tx);
  },

  async getBookUnit(articleId, unitIndex) {
    const db = await openOfflineDb();
    if (!db) return null;
    const tx = db.transaction(STORE_BOOK_UNITS, "readonly");
    const row = (await requestPromise(
      tx.objectStore(STORE_BOOK_UNITS).get(bookUnitKey(articleId, unitIndex)),
    )) as OfflineBookUnitRecord | undefined;
    return row ?? null;
  },

  async countBookUnits(articleId) {
    const db = await openOfflineDb();
    if (!db) return 0;
    return requestPromise(
      db
        .transaction(STORE_BOOK_UNITS, "readonly")
        .objectStore(STORE_BOOK_UNITS)
        .index("by_articleId")
        .count(articleId),
    );
  },

  async putBookUnit(record) {
    await saveWhileSignedIn(
      STORE_BOOK_UNITS,
      record.readerId,
      async () => record,
    );
  },

  async getImageLedger(readerId) {
    const db = await openOfflineDb();
    if (!db) return null;
    const tx = db.transaction(STORE_META, "readonly");
    const row = (await requestPromise(
      tx.objectStore(STORE_META).get(IMAGES_KEY),
    )) as { key: string; value: ImageLedger } | undefined;
    return row?.value.readerId === readerId ? row.value : null;
  },

  async saveImageLedger(ledger) {
    await saveWhileSignedIn(STORE_META, ledger.readerId, async () => ({
      key: IMAGES_KEY,
      value: ledger,
    }));
  },

  async listOutbox() {
    const db = await openOfflineDb();
    if (!db) return [];
    const tx = db.transaction(STORE_OUTBOX, "readonly");
    const rows = (await requestPromise(
      tx.objectStore(STORE_OUTBOX).getAll(),
    )) as OfflineMutation[];
    return inOrder(rows);
  },

  async changeOutbox(change) {
    const db = await writableDb();
    const tx = db.transaction([STORE_OUTBOX, STORE_META], "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_OUTBOX);
    const meta = tx.objectStore(STORE_META);
    const [rows, row] = await Promise.all([
      requestPromise(store.getAll()) as Promise<OfflineMutation[]>,
      requestPromise(meta.get(SERVER_IDS_KEY)) as Promise<
        { key: string; value: Record<string, string> } | undefined
      >,
    ]);
    const next = change({ entries: inOrder(rows), ids: row?.value ?? {} });
    store.clear();
    for (const entry of next.entries) store.put(entry);
    meta.put({ key: SERVER_IDS_KEY, value: next.ids });
    await done;
    return next.entries;
  },

  async clearLibrary() {
    await clearOfflineCaches();
    if (typeof indexedDB === "undefined") return;
    const db = await writableDb();
    const tx = db.transaction(
      [STORE_META, STORE_ARTICLES, STORE_BOOK_UNITS],
      "readwrite",
    );
    tx.objectStore(STORE_META).delete("session");
    tx.objectStore(STORE_META).delete("sync");
    tx.objectStore(STORE_META).delete(IMAGES_KEY);
    tx.objectStore(STORE_ARTICLES).clear();
    tx.objectStore(STORE_BOOK_UNITS).clear();
    await transactionDone(tx);
  },

  async clearAll(readerId) {
    await this.clearLibrary();
    await this.changeOutbox(({ entries, ids }) => ({
      entries: entries.filter((entry) => entry.readerId !== readerId),
      ids,
    }));
  },
};
