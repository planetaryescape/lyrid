import {
  ANSWER_NOT_FOUND,
  ARTICLE_NOT_FOUND,
  FINAL_REFUSALS,
  HIGHLIGHT_NOT_FOUND,
  missing,
  PART_CHANGED,
  PART_MISSING,
  SIGN_IN,
  STATUS_CHANGED,
} from "@lyrid/backend/refusals";
import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { articleCard, bookUnitKey, type OfflineStore } from "./db";
import type { ImageLedger } from "./images";
import { enqueueInOutbox, offlineTempId } from "./overlay";
import {
  type ArticleBundleResponse,
  type BookUnitBundleResponse,
  flushOfflineOutbox,
  type ManifestPage,
  type OfflineSyncAdapter,
  syncUnreadLibrary,
} from "./sync";
import type {
  OfflineArticleRecord,
  OfflineBookUnitRecord,
  OfflineMeta,
  OfflineMutation,
  OfflineMutationPayload,
  OfflineOutboxState,
  OfflineSession,
} from "./types";

function createMemoryStore(): OfflineStore {
  let session: OfflineSession | null = null;
  let meta: OfflineMeta | null = null;
  let ledger: ImageLedger | null = null;
  const articles = new Map<string, OfflineArticleRecord>();
  const bookUnits = new Map<string, OfflineBookUnitRecord>();
  let outbox: OfflineOutboxState = { entries: [], ids: {} };

  return {
    async getSession() {
      return session;
    },
    async saveSession(next) {
      session = next;
    },
    async getMeta() {
      return meta;
    },
    async saveMeta(next) {
      meta = next;
    },
    async getArticle(articleId) {
      return articles.get(articleId) ?? null;
    },
    async listArticleCards() {
      return [...articles.values()]
        .map(articleCard)
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    async putArticle(record, merge) {
      const stored = articles.get(record.articleId);
      articles.set(
        record.articleId,
        merge && stored?.readerId === record.readerId ? merge(stored) : record,
      );
    },
    async updateArticle(readerId, articleId, change) {
      const record = articles.get(articleId);
      if (record?.readerId === readerId)
        articles.set(articleId, change(record));
    },
    async getImageLedger(readerId) {
      return ledger?.readerId === readerId ? ledger : null;
    },
    async saveImageLedger(next) {
      ledger = structuredClone(next);
    },
    async deleteArticle(articleId) {
      articles.delete(articleId);
      for (const key of [...bookUnits.keys()]) {
        if (key.startsWith(`${articleId}:`)) bookUnits.delete(key);
      }
    },
    async getBookUnit(articleId, unitIndex) {
      return bookUnits.get(bookUnitKey(articleId, unitIndex)) ?? null;
    },
    async countBookUnits(articleId) {
      return [...bookUnits.values()].filter(
        (unit) => unit.articleId === articleId,
      ).length;
    },
    async putBookUnit(record) {
      bookUnits.set(record.id, record);
    },
    async listOutbox() {
      return [...outbox.entries];
    },
    async changeOutbox(change) {
      outbox = change(outbox);
      return [...outbox.entries];
    },
    async clearLibrary() {
      session = null;
      meta = null;
      ledger = null;
      articles.clear();
      bookUnits.clear();
    },
    async clearAll(readerId) {
      await this.clearLibrary();
      outbox = {
        entries: outbox.entries.filter((item) => item.readerId !== readerId),
        ids: outbox.ids,
      };
    },
  };
}

let entryCount = 0;
function enqueue(store: OfflineStore, payload: OfflineMutationPayload) {
  entryCount += 1;
  const entry: OfflineMutation = {
    ...payload,
    id: String(entryCount),
    readerId: "default_user",
    createdAt: entryCount,
    attempts: 0,
  };
  return store.changeOutbox((state) => enqueueInOutbox(state, entry));
}

const noteCreate = (clientKey: string, words: string) =>
  ({
    type: "note.create",
    clientKey,
    articleId: "a1",
    selectedText: "Quote",
    content: `<p>${words}</p>`,
    contentPlain: words,
  }) as const;

const noteUpdate = (noteId: string, words: string) =>
  ({
    type: "note.update",
    noteId,
    articleId: "a1",
    content: `<p>${words}</p>`,
    contentPlain: words,
  }) as const;

const highlightCreate = (clientKey: string) =>
  ({
    type: "highlight.create",
    clientKey,
    articleId: "a1",
    kind: "highlight",
    color: "yellow",
    text: "Highlight me",
  }) as const;

const marginNoteKeep = (clientKey: string) =>
  ({
    type: "marginNote.keep",
    clientKey,
    annotationId: "n1",
    articleId: "a1",
    unitIndex: 3,
    paragraphIndex: 2,
    kind: "fallacy",
    fallacyName: "straw man",
    selection: "Critics say more.",
    content: "Critics say less.",
  }) as const;

const answerRemove = (threadId: string) =>
  ({
    type: "answer.remove",
    threadId,
    articleId: "a1",
    unitIndex: 3,
  }) as const;

const finishCheckpoint = {
  articleId: "a1",
  visitId: "00000000-0000-4000-8000-000000000001",
  day: "2026-12-14",
  startedAt: 1,
  updatedAt: 10,
  activeTimeMs: 5,
  visibleTimeMs: 5,
  timeSpentMs: 5,
  maxScrollPercent: 100,
  annotationsOpened: [],
  finished: true,
};

function createFakeAdapter(
  overrides: Partial<OfflineSyncAdapter> = {},
): OfflineSyncAdapter {
  return {
    fetchManifestPage: vi.fn(async (): Promise<ManifestPage> => ({
      page: [],
      isDone: true,
      continueCursor: "",
    })),
    fetchArticleBundle: vi.fn(async () => null),
    fetchBookUnitBundle: vi.fn(async () => null),
    fetchMarginaliaPage: vi.fn(async () => ({
      page: [],
      isDone: true,
      continueCursor: "",
    })),
    fetchBookImagePage: vi.fn(async () => ({
      page: [],
      isDone: true,
      continueCursor: "",
    })),
    createHighlight: vi.fn(async () => "srv-h-1"),
    setHighlightColor: vi.fn(async () => {}),
    removeHighlight: vi.fn(async () => {}),
    createNote: vi.fn(async () => "srv-n-1"),
    updateNote: vi.fn(async () => {}),
    removeNote: vi.fn(async () => {}),
    keepMarginNote: vi.fn(async () => "srv-t-1"),
    keepAnswer: vi.fn(async () => "srv-answer"),
    updateAnswer: vi.fn(async () => {}),
    recordLookup: vi.fn(async () => {}),
    removeAnswer: vi.fn(async () => {}),
    archiveArticle: vi.fn(async () => {}),
    restoreArticle: vi.fn(async () => {}),
    sendCheckpoint: vi.fn(async () => {}),
    recordBookProgress: vi.fn(async () => {}),
    drainCheckpoints: vi.fn(async () => {}),
    imageCache: () => ({
      savedUrls: async () => new Set(),
      savedBytes: async () => 0,
      remove: async () => {},
      save: async () => "later",
    }),
    warmShellRoutes: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("offline sync engine", () => {
  it("syncs unread articles and multi-unit books, caches book images, and prunes finished items without pending edits", async () => {
    const store = createMemoryStore();
    await store.putArticle({
      articleId: "stale-finished",
      readerId: "default_user",
      manifestVersion: "v1",
      createdAt: 100,
      syncedAt: 100,
      article: {
        _id: "stale-finished",
        title: "Old Read",
        url: "https://example.com/old",
        annotationStatus: "annotated",
        extractionStatus: "extracted",
      },
      feed: null,
      isBook: false,
      bookOutline: null,
      bookSummaries: null,
      bookProgress: null,
      imageUrls: [],
      resume: null,
      isLoved: false,
      summary: null,
      reflection: null,
      annotations: [],
      highlights: [],
      notes: [],
      threads: [],
    });

    const bundleArticle: ArticleBundleResponse = {
      article: {
        _id: "a1",
        title: "Fresh Article",
        url: "https://example.com/a1",
        content: "Hello offline",
        contentHtml: "<p>Hello offline</p>",
        annotationStatus: "annotated",
        extractionStatus: "extracted",
      },
      feed: null,
      readingTimeZone: "UTC",
      isBook: false,
      bookOutline: null,
      bookSummaries: null,
      bookProgress: null,
      imageUrls: [],
      imagesComplete: true,
      unitRevisions: [],
      marginaliaComplete: true,
      resume: null,
      isLoved: false,
      summary: null,
      reflection: null,
      annotations: [],
      highlights: [],
      notes: [],
      threads: [],
    };

    const bundleBook: ArticleBundleResponse = {
      article: {
        _id: "b1",
        title: "Book One",
        url: "upload:book1",
        annotationStatus: "skipped",
        extractionStatus: "extracted",
        bookUnitCount: 2,
      },
      feed: null,
      readingTimeZone: "UTC",
      isBook: true,
      bookOutline: [
        { title: "Part 1", minutes: 5 },
        { title: "Part 2", minutes: 6 },
      ],
      bookSummaries: [null, null],
      bookProgress: {
        unit: 0,
        scroll: 20,
        finishedThrough: -1,
        nextUnit: 0,
      },
      imageUrls: ["https://storage.example/img1.png"],
      imagesComplete: true,
      unitRevisions: [],
      marginaliaComplete: true,
      resume: null,
      isLoved: false,
      summary: null,
      reflection: null,
      annotations: [],
      highlights: [],
      notes: [],
      threads: [],
    };

    const unitFor = (unitIndex: number): BookUnitBundleResponse => ({
      articleId: "b1",
      unitIndex,
      unitKey: `u-${unitIndex}`,
      unitTitle: `Part ${unitIndex + 1}`,
      bookFormat: "epub",
      content: `Text ${unitIndex}`,
      contentHtml: `<p>Text ${unitIndex}</p>`,
      wordCount: 500,
      estimatedReadMinutes: 5,
      annotationStatus: "annotated",
      revision: 0,
      marginaliaComplete: true,
      annotations: [],
      highlights: [],
      notes: [],
      threads: [],
    });

    const adapter = createFakeAdapter({
      fetchManifestPage: vi.fn(async () => ({
        page: [
          {
            _id: "b1",
            title: "Book One",
            url: "upload:book1",
            annotationStatus: "skipped" as const,
            isBook: true,
            bookUnitCount: 2,
            createdAt: 2000,
            resume: null,
            bookProgress: bundleBook.bookProgress,
            contentVersion: "book:2:0",
          },
          {
            _id: "a1",
            title: "Fresh Article",
            url: "https://example.com/a1",
            annotationStatus: "annotated" as const,
            isBook: false,
            createdAt: 1900,
            resume: null,
            bookProgress: null,
            contentVersion: "annotated:1:0",
          },
        ],
        isDone: true,
        continueCursor: "",
        readingTimeZone: "UTC",
      })),
      fetchArticleBundle: vi.fn(async (id) =>
        id === "a1" ? bundleArticle : id === "b1" ? bundleBook : null,
      ),
      fetchBookUnitBundle: vi.fn(async (_id, unitIndex) => unitFor(unitIndex)),
    });

    const result = await syncUnreadLibrary(store, adapter, "default_user", {
      now: 5000,
    });
    expect(result.syncedCount).toBe(2);
    expect(result.syncedBooks).toBe(1);
    expect(await store.getArticle("stale-finished")).toBeNull();
    expect((await store.getArticle("a1"))?.article.title).toBe("Fresh Article");
    expect(await store.countBookUnits("b1")).toBe(2);
    expect((await store.getArticle("b1"))?.imageUrls).toEqual([
      "https://storage.example/img1.png",
    ]);
    expect((await store.getMeta())?.imagesPending).toBe(true);
    expect(adapter.warmShellRoutes).toHaveBeenCalledTimes(1);
  });

  const entryFor = (
    id: string,
    contentVersion: string,
    book?: { unit: number; nextUnit: number; units: number },
  ): ManifestPage["page"][number] => ({
    _id: id,
    title: id,
    url: `https://example.com/${id}`,
    annotationStatus: "annotated",
    isBook: Boolean(book),
    bookUnitCount: book?.units,
    createdAt: 1000,
    resume: null,
    bookProgress: book
      ? {
          unit: book.unit,
          scroll: 50,
          finishedThrough: book.unit - 1,
          nextUnit: book.nextUnit,
        }
      : null,
    contentVersion,
  });

  const library = (entries: ManifestPage["page"]) =>
    createFakeAdapter({
      fetchManifestPage: vi.fn(async () => ({
        page: entries,
        isDone: true,
        continueCursor: "",
      })),
      fetchArticleBundle: vi.fn(
        async (id): Promise<ArticleBundleResponse | null> => {
          const entry = entries.find((item) => item._id === id);
          if (!entry) return null;
          return {
            article: {
              _id: id,
              title: id,
              url: entry.url,
              annotationStatus: "annotated",
              extractionStatus: "extracted",
              bookUnitCount: entry.bookUnitCount,
            },
            feed: null,
            isBook: entry.isBook,
            bookOutline: entry.isBook ? [{ title: "Part", minutes: 5 }] : null,
            bookSummaries: null,
            bookProgress: entry.bookProgress,
            imageUrls: [],
            imagesComplete: true,
            unitRevisions: [],
            marginaliaComplete: true,
            resume: null,
            isLoved: false,
            summary: null,
            reflection: null,
            annotations: [],
            highlights: [],
            notes: [],
            threads: [],
          };
        },
      ),
      fetchBookUnitBundle: vi.fn(
        async (articleId, unitIndex): Promise<BookUnitBundleResponse> => ({
          articleId,
          unitIndex,
          unitKey: `u-${unitIndex}`,
          unitTitle: "Part",
          bookFormat: "epub",
          content: "Text",
          contentHtml: "<p>Text</p>",
          wordCount: 1,
          estimatedReadMinutes: 1,
          annotationStatus: "annotated",
          revision: 0,
          marginaliaComplete: true,
          annotations: [],
          highlights: [],
          notes: [],
          threads: [],
        }),
      ),
    });

  it("downloads an unchanged library once", async () => {
    const store = createMemoryStore();
    const entries = [
      entryFor("a1", "v1"),
      entryFor("b1", "v1", { unit: 0, nextUnit: 0, units: 3 }),
    ];
    await syncUnreadLibrary(store, library(entries), "default_user", {
      now: 0,
    });
    const later = library(entries);
    const result = await syncUnreadLibrary(store, later, "default_user", {
      now: 24 * 60 * 60_000,
    });
    expect(result.syncedCount).toBe(2);
    expect(later.fetchArticleBundle).not.toHaveBeenCalled();
    expect(later.fetchBookUnitBundle).not.toHaveBeenCalled();
  });

  it("takes a new reading place from the library list without downloading the book again", async () => {
    const store = createMemoryStore();
    await syncUnreadLibrary(
      store,
      library([entryFor("b1", "v1", { unit: 4, nextUnit: 4, units: 10 })]),
      "default_user",
      { now: 0 },
    );
    const moved = library([
      entryFor("b1", "v1", { unit: 5, nextUnit: 6, units: 10 }),
    ]);
    await syncUnreadLibrary(store, moved, "default_user", { now: 1000 });
    expect(moved.fetchArticleBundle).not.toHaveBeenCalled();
    expect(moved.fetchBookUnitBundle).not.toHaveBeenCalled();
    expect((await store.getArticle("b1"))?.bookProgress).toMatchObject({
      unit: 5,
      nextUnit: 6,
    });
  });

  it("keeps the place on this device when the server's is older", async () => {
    const store = createMemoryStore();
    const at = (percent: number, lastActivityAt: number, version = "v1") => ({
      ...entryFor("a1", version),
      resume: { percent, lastActivityAt },
    });
    await syncUnreadLibrary(store, library([at(10, 100)]), "default_user", {
      now: 0,
    });
    await store.updateArticle("default_user", "a1", (record) => ({
      ...record,
      resume: { percent: 60, lastActivityAt: 300 },
    }));

    await syncUnreadLibrary(store, library([at(20, 200)]), "default_user");
    expect((await store.getArticle("a1"))?.resume?.percent).toBe(60);
    await syncUnreadLibrary(
      store,
      library([at(20, 200, "v2")]),
      "default_user",
    );
    expect((await store.getArticle("a1"))?.resume?.percent).toBe(60);
    await syncUnreadLibrary(
      store,
      library([at(80, 400, "v2")]),
      "default_user",
    );
    expect((await store.getArticle("a1"))?.resume?.percent).toBe(80);
  });

  it("keeps a place saved on this device while the item was downloading", async () => {
    const store = createMemoryStore();
    const at = (percent: number, lastActivityAt: number, version: string) => ({
      ...entryFor("a1", version),
      resume: { percent, lastActivityAt },
    });
    await syncUnreadLibrary(
      store,
      library([at(10, 100, "v1")]),
      "default_user",
    );
    const put = store.putArticle;
    store.putArticle = async (record, merge) => {
      await store.updateArticle("default_user", "a1", (stored) => ({
        ...stored,
        resume: { percent: 60, lastActivityAt: 300 },
      }));
      await put(record, merge);
    };

    await syncUnreadLibrary(
      store,
      library([at(20, 200, "v2")]),
      "default_user",
    );
    const saved = await store.getArticle("a1");
    expect(saved?.manifestVersion).toBe("v2");
    expect(saved?.resume).toEqual({ percent: 60, lastActivityAt: 300 });
  });

  it("downloads only the book part that changed on another device", async () => {
    const store = createMemoryStore();
    const book = { unit: 0, nextUnit: 0, units: 10 };
    await syncUnreadLibrary(
      store,
      library([entryFor("b1", "v1", book)]),
      "default_user",
      { now: 0 },
    );
    const changed = library([entryFor("b1", "v2", book)]);
    const fetchBundle = changed.fetchArticleBundle;
    changed.fetchArticleBundle = async (id) => {
      const bundle = await fetchBundle(id);
      return (
        bundle && { ...bundle, unitRevisions: [{ unitIndex: 7, revision: 3 }] }
      );
    };
    await syncUnreadLibrary(store, changed, "default_user", { now: 1000 });
    expect(
      vi.mocked(changed.fetchBookUnitBundle).mock.calls.map(([, unit]) => unit),
    ).toEqual([7]);
  });

  it("continues a book that stopped partway instead of starting again", async () => {
    const store = createMemoryStore();
    const entries = [entryFor("b1", "v1", { unit: 0, nextUnit: 0, units: 4 })];
    const broken = library(entries);
    const fetchUnit = broken.fetchBookUnitBundle;
    broken.fetchBookUnitBundle = async (id, unit) => {
      if (unit === 2) throw new Error("Connection lost");
      return fetchUnit(id, unit);
    };
    const first = await syncUnreadLibrary(store, broken, "default_user", {
      now: 0,
    });
    expect(first.failedCount).toBe(1);
    const later = library(entries);
    await syncUnreadLibrary(store, later, "default_user", { now: 1000 });
    expect(
      vi.mocked(later.fetchBookUnitBundle).mock.calls.map(([, unit]) => unit),
    ).toEqual([2, 3]);
  });

  it("pages through every mark when they don't fit in one answer", async () => {
    const store = createMemoryStore();
    const adapter = library([entryFor("a1", "v1")]);
    const fetchBundle = adapter.fetchArticleBundle;
    adapter.fetchArticleBundle = async (id) => {
      const bundle = await fetchBundle(id);
      return bundle && { ...bundle, marginaliaComplete: false };
    };
    const mark = (id: string) => ({
      _id: id,
      articleId: "a1",
      kind: "highlight" as const,
      text: id,
      createdAt: 1,
    });
    adapter.fetchMarginaliaPage = (async ({
      kind,
      cursor,
    }: {
      kind: string;
      cursor: string | null;
    }) => ({
      page: kind === "highlights" ? [mark(cursor ?? "first")] : [],
      isDone: cursor !== null,
      continueCursor: "second",
    })) as OfflineSyncAdapter["fetchMarginaliaPage"];

    await syncUnreadLibrary(store, adapter, "default_user");

    expect(
      (await store.getArticle("a1"))?.highlights.map(({ _id }) => _id),
    ).toEqual(["first", "second"]);
  });

  it("stops asking for more marks once the download is stopped", async () => {
    const store = createMemoryStore();
    const stopping = new AbortController();
    const adapter = library([entryFor("a1", "v1")]);
    const fetchBundle = adapter.fetchArticleBundle;
    adapter.fetchArticleBundle = async (id) => {
      const bundle = await fetchBundle(id);
      return bundle && { ...bundle, marginaliaComplete: false };
    };
    const fetchPage = vi.fn(async () => {
      stopping.abort();
      return { page: [], isDone: false, continueCursor: "more" };
    });
    adapter.fetchMarginaliaPage =
      fetchPage as OfflineSyncAdapter["fetchMarginaliaPage"];

    await syncUnreadLibrary(store, adapter, "default_user", {
      signal: stopping.signal,
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(await store.getArticle("a1")).toBeNull();
  });

  it("lists every picture of an article and of a book with many", async () => {
    const store = createMemoryStore();
    const adapter = library([
      entryFor("a1", "v1"),
      entryFor("b1", "v1", { unit: 0, nextUnit: 0, units: 1 }),
    ]);
    const fetchBundle = adapter.fetchArticleBundle;
    adapter.fetchArticleBundle = async (id) => {
      const bundle = await fetchBundle(id);
      if (!bundle) return null;
      return id === "b1"
        ? { ...bundle, imageUrls: ["one"], imagesComplete: false }
        : {
            ...bundle,
            article: {
              ...bundle.article,
              contentHtml: '<img src="http://news.example/a.png?x=1&amp;y=2">',
            },
          };
    };
    adapter.fetchBookImagePage = async (_id, cursor) => ({
      page: [cursor ?? "one"],
      isDone: cursor !== null,
      continueCursor: "two",
    });

    await syncUnreadLibrary(store, adapter, "default_user");

    expect((await store.getArticle("a1"))?.imageUrls).toEqual([
      "https://news.example/a.png?x=1&y=2",
    ]);
    expect((await store.getArticle("b1"))?.imageUrls).toEqual(["one", "two"]);
  });

  it("keeps the rest of the library when one item fails to download", async () => {
    const store = createMemoryStore();
    const adapter = library([entryFor("bad", "v1"), entryFor("a1", "v1")]);
    const fetchBundle = adapter.fetchArticleBundle;
    adapter.fetchArticleBundle = async (id) => {
      if (id === "bad") throw new Error("Too many bytes read");
      return fetchBundle(id);
    };
    const result = await syncUnreadLibrary(store, adapter, "default_user");
    expect(result).toMatchObject({ syncedCount: 1, failedCount: 1 });
    expect(await store.getArticle("a1")).not.toBeNull();
  });

  it("writes nothing more after the reader signs out during a download", async () => {
    const store = createMemoryStore();
    const leaving = new AbortController();
    const adapter = library([entryFor("a1", "v1")]);
    const fetchBundle = adapter.fetchArticleBundle;
    adapter.fetchArticleBundle = async (id) => {
      leaving.abort();
      return fetchBundle(id);
    };

    await syncUnreadLibrary(store, adapter, "default_user", {
      signal: leaving.signal,
    });

    expect(await store.listArticleCards()).toEqual([]);
    expect(await store.getMeta()).toBeNull();
  });

  it("deletes nothing when the list of unread items is cut short", async () => {
    const store = createMemoryStore();
    await syncUnreadLibrary(
      store,
      library([entryFor("a1", "v1")]),
      "default_user",
    );
    const controller = new AbortController();
    await syncUnreadLibrary(
      store,
      createFakeAdapter({
        fetchManifestPage: async () => {
          controller.abort();
          return { page: [], isDone: false, continueCursor: "next" };
        },
      }),
      "default_user",
      { signal: controller.signal },
    );
    expect(await store.getArticle("a1")).not.toBeNull();
  });
});

describe("offline outbox", () => {
  it("sends a note written offline with its latest words", async () => {
    const store = createMemoryStore();
    await enqueue(store, noteCreate("n1", "Initial"));
    await enqueue(store, noteUpdate(offlineTempId("note", "n1"), "Revised"));
    await enqueue(store, highlightCreate("h1"));
    const adapter = createFakeAdapter();

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result).toMatchObject({ error: null, synced: 2, remaining: [] });
    expect(adapter.createNote).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: "n1", contentPlain: "Revised" }),
    );
    expect(adapter.createHighlight).toHaveBeenCalledWith(
      expect.objectContaining({ clientKey: "h1" }),
    );
  });

  it("keeps words written while the same note is being sent", async () => {
    const store = createMemoryStore();
    const tempId = offlineTempId("note", "n1");
    await enqueue(store, noteCreate("n1", "First"));
    const adapter = createFakeAdapter({
      createNote: vi.fn(async () => {
        await enqueue(store, noteUpdate(tempId, "Second"));
        await enqueue(store, highlightCreate("h1"));
        return "server-note";
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result.remaining).toEqual([]);
    expect(adapter.updateNote).toHaveBeenCalledWith(
      expect.objectContaining({
        noteId: "server-note",
        contentPlain: "Second",
      }),
    );
    expect(adapter.createHighlight).toHaveBeenCalledTimes(1);
  });

  it("sends a later edit to the saved note when the editor still holds the offline id", async () => {
    const store = createMemoryStore();
    await enqueue(store, noteCreate("n1", "First"));
    await flushOfflineOutbox(store, createFakeAdapter(), "default_user");
    await enqueue(store, noteUpdate(offlineTempId("note", "n1"), "Later"));
    const adapter = createFakeAdapter();

    await flushOfflineOutbox(store, adapter, "default_user");

    expect(adapter.updateNote).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: "srv-n-1", contentPlain: "Later" }),
    );
  });

  it("keeps a note whose article is gone and still sends the rest", async () => {
    const store = createMemoryStore();
    await enqueue(store, noteCreate("n1", "My words"));
    await enqueue(store, highlightCreate("h1"));
    const adapter = createFakeAdapter({
      createNote: vi.fn(async () => {
        throw missing(ARTICLE_NOT_FOUND);
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");
    await flushOfflineOutbox(store, adapter, "default_user");

    expect(result.synced).toBe(1);
    expect(await store.listOutbox()).toEqual([
      expect.objectContaining({ contentPlain: "My words", blocked: true }),
    ]);
    expect(adapter.createNote).toHaveBeenCalledTimes(1);
  });

  it("drops a change the server refuses for good, even when the error text is hidden", async () => {
    const store = createMemoryStore();
    await enqueue(store, {
      type: "highlight.setColor",
      highlightId: "srv-h-9",
      articleId: "a1",
      color: "yellow",
    });
    const adapter = createFakeAdapter({
      setHighlightColor: vi.fn(async () => {
        throw Object.assign(missing(HIGHLIGHT_NOT_FOUND), {
          message: "[Request ID: 1] Server Error",
        });
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result).toMatchObject({ error: null, remaining: [] });
  });

  it.each([PART_MISSING, PART_CHANGED])(
    "drops a book place the server refuses with: %s",
    async (sentence) => {
      const store = createMemoryStore();
      await enqueue(store, {
        type: "book.recordProgress",
        articleId: "a1",
        unitIndex: 2,
        unitKey: "u2",
        scrollPercent: 40,
      });
      const adapter = createFakeAdapter({
        recordBookProgress: vi.fn(async () => {
          throw new ConvexError(sentence);
        }),
      });

      const result = await flushOfflineOutbox(store, adapter, "default_user");

      expect(result).toMatchObject({ error: null, remaining: [] });
    },
  );

  it("retries a failure that only reads like a refusal", async () => {
    const store = createMemoryStore();
    await enqueue(store, highlightCreate("h1"));
    const adapter = createFakeAdapter({
      createHighlight: vi.fn(async () => {
        throw new Error("Article not found");
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result.error).not.toBeNull();
    expect(result.remaining).toHaveLength(1);
  });

  it("retries a refusal the reader can put right", async () => {
    const store = createMemoryStore();
    await enqueue(store, highlightCreate("h1"));
    const refusal = "You have reached today's limit.";
    const adapter = createFakeAdapter({
      createHighlight: vi.fn(async () => {
        throw new ConvexError(refusal);
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(FINAL_REFUSALS.has(refusal)).toBe(false);
    expect(result.remaining).toHaveLength(1);
  });

  it("holds a failed write and its edits for the next sync without stopping others", async () => {
    const store = createMemoryStore();
    await enqueue(store, noteCreate("n1", "First"));
    await enqueue(store, highlightCreate("h1"));
    const failing = createFakeAdapter({
      createNote: vi.fn(async () => {
        throw new Error("Server Error");
      }),
    });

    const failed = await flushOfflineOutbox(store, failing, "default_user");
    expect(failed.error).not.toBeNull();
    expect(failing.createHighlight).toHaveBeenCalledTimes(1);

    await enqueue(store, noteUpdate(offlineTempId("note", "n1"), "Second"));
    const adapter = createFakeAdapter();
    const result = await flushOfflineOutbox(store, adapter, "default_user");
    expect(result).toMatchObject({ error: null, remaining: [] });
    expect(adapter.createNote).toHaveBeenCalledWith(
      expect.objectContaining({ contentPlain: "First" }),
    );
    expect(adapter.updateNote).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: "srv-n-1", contentPlain: "Second" }),
    );
  });

  it("deletes a highlight that the server may have saved before the answer was lost", async () => {
    const store = createMemoryStore();
    await enqueue(store, highlightCreate("h1"));
    const lost = createFakeAdapter({
      createHighlight: vi.fn(async () => {
        throw new Error("Connection lost");
      }),
    });
    await flushOfflineOutbox(store, lost, "default_user");
    await enqueue(store, {
      type: "highlight.remove",
      highlightId: offlineTempId("highlight", "h1"),
      articleId: "a1",
    });
    const adapter = createFakeAdapter();

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result.remaining).toEqual([]);
    expect(adapter.removeHighlight).toHaveBeenCalledWith({
      highlightId: "srv-h-1",
    });
  });

  it("sends a margin note kept offline with its own words, in case the margin changed", async () => {
    const store = createMemoryStore();
    await enqueue(store, marginNoteKeep("k1"));
    const adapter = createFakeAdapter();

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result).toMatchObject({
      error: null,
      remaining: [],
      touched: [{ articleId: "a1", unitIndex: 3 }],
    });
    expect(adapter.keepMarginNote).toHaveBeenCalledWith({
      annotationId: "n1",
      paragraphIndex: 2,
      copy: {
        articleId: "a1",
        unitIndex: 3,
        type: "fallacy",
        fallacyName: "straw man",
        selection: "Critics say more.",
        content: "Critics say less.",
      },
    });
  });

  it("syncs a definition and a follow-up added while its answer is being saved, exactly once", async () => {
    const store = createMemoryStore();
    const place = { articleId: "a1", unitIndex: 3 };
    const lookup = {
      word: "bass",
      sentence: "She played the bass.",
      sense: "A musical instrument.",
      occurrence: 1,
    };
    const model = "device:browser";
    const answer = {
      answerId: "q1",
      mode: "define" as const,
      selection: "bass",
      occurrence: 1,
      model,
      turns: [{ role: "assistant" as const, content: lookup.sense }],
    };
    const threadId = offlineTempId("answer", answer.answerId);
    await enqueue(store, { type: "lookup.record", ...place, lookup });
    await enqueue(store, { type: "answer.keep", ...place, answer });
    const adapter = createFakeAdapter({
      keepAnswer: vi.fn(async () => {
        await enqueue(store, {
          type: "answer.update",
          ...place,
          threadId,
          model,
          turns: [
            ...answer.turns,
            { role: "user", content: "Which clue?" },
            { role: "assistant", content: "Played." },
          ],
        });
        return "saved-thread";
      }),
    });
    expect(
      (await flushOfflineOutbox(store, adapter, "a-different-reader")).synced,
    ).toBe(0);
    const first = await flushOfflineOutbox(store, adapter, "default_user");
    expect(first.synced).toBe(3);
    expect(first.remaining).toEqual([]);
    await flushOfflineOutbox(store, adapter, "default_user");
    expect(adapter.recordLookup).toHaveBeenCalledExactlyOnceWith({
      ...place,
      ...lookup,
    });
    expect(adapter.keepAnswer).toHaveBeenCalledExactlyOnceWith({
      ...place,
      ...answer,
    });
    expect(adapter.updateAnswer).toHaveBeenCalledExactlyOnceWith({
      threadId: "saved-thread",
      model,
      turns: [
        ...answer.turns,
        { role: "user", content: "Which clue?" },
        { role: "assistant", content: "Played." },
      ],
    });
    await enqueue(store, answerRemove(threadId));
    await flushOfflineOutbox(store, adapter, "default_user");
    expect(adapter.removeAnswer).toHaveBeenCalledWith({
      threadId: "saved-thread",
    });
  });

  it("retries a dropped save with the same answer identity and sends the pending follow-up to the saved row", async () => {
    const store = createMemoryStore();
    const place = { articleId: "a1", unitIndex: 3 };
    const model = "device:browser";
    const answer = {
      answerId: "q1",
      mode: "ask" as const,
      selection: "ferry",
      question: "When?",
      model,
      turns: [{ role: "assistant" as const, content: "Noon." }],
    };
    await enqueue(store, { type: "answer.keep", ...place, answer });
    const lost = createFakeAdapter({
      keepAnswer: vi.fn(async () => {
        throw new Error("Disconnected");
      }),
    });
    const first = await flushOfflineOutbox(store, lost, "default_user");
    expect(first.remaining).toHaveLength(1);
    await enqueue(store, {
      type: "answer.update",
      ...place,
      threadId: offlineTempId("answer", "q1"),
      model,
      turns: [
        ...answer.turns,
        { role: "user", content: "Where?" },
        { role: "assistant", content: "The docks." },
      ],
    });
    const retry = createFakeAdapter();
    expect(
      (await flushOfflineOutbox(store, retry, "default_user")).remaining,
    ).toEqual([]);
    expect(retry.keepAnswer).toHaveBeenCalledWith({ ...answer, ...place });
    expect(retry.updateAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "srv-answer",
        model,
        turns: expect.arrayContaining([
          { role: "assistant", content: "The docks." },
        ]),
      }),
    );
  });

  it("deletes a kept margin note that the server may have saved before the answer was lost", async () => {
    const store = createMemoryStore();
    await enqueue(store, marginNoteKeep("k1"));
    const lost = createFakeAdapter({
      keepMarginNote: vi.fn(async () => {
        throw new Error("Connection lost");
      }),
    });
    await flushOfflineOutbox(store, lost, "default_user");
    await enqueue(store, answerRemove(offlineTempId("answer", "k1")));
    const adapter = createFakeAdapter();

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result.remaining).toEqual([]);
    expect(adapter.removeAnswer).toHaveBeenCalledWith({ threadId: "srv-t-1" });
  });

  it("keeps a margin note again after the first copy was deleted", async () => {
    const store = createMemoryStore();
    await enqueue(store, marginNoteKeep("k1"));
    await flushOfflineOutbox(store, createFakeAdapter(), "default_user");
    await enqueue(store, answerRemove(offlineTempId("answer", "k1")));
    await enqueue(store, marginNoteKeep("k2"));
    const adapter = createFakeAdapter();

    await flushOfflineOutbox(store, adapter, "default_user");

    expect(adapter.removeAnswer).toHaveBeenCalledWith({ threadId: "srv-t-1" });
    expect(adapter.keepMarginNote).toHaveBeenCalledTimes(1);
  });

  it("stops deleting an answer that is already gone", async () => {
    const store = createMemoryStore();
    await enqueue(store, answerRemove("srv-t-9"));
    const adapter = createFakeAdapter({
      removeAnswer: vi.fn(async () => {
        throw missing(ANSWER_NOT_FOUND);
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result).toMatchObject({ error: null, remaining: [] });
  });

  it("finishes an article from its own saved place, whatever the reading queue does", async () => {
    const store = createMemoryStore();
    await enqueue(store, {
      type: "article.finish",
      articleId: "a1",
      finishedAt: 10,
      checkpoints: [finishCheckpoint],
    });
    const adapter = createFakeAdapter({
      drainCheckpoints: vi.fn(async () => {
        throw new Error("Session not found");
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(result).toMatchObject({ error: null, synced: 1, remaining: [] });
    expect(adapter.sendCheckpoint).toHaveBeenCalledWith(finishCheckpoint);
  });

  it("does not finish an article marked unread before the change was sent", async () => {
    const store = createMemoryStore();
    await enqueue(store, {
      type: "article.finish",
      articleId: "a1",
      finishedAt: 10,
      checkpoints: [finishCheckpoint],
    });
    await enqueue(store, { type: "article.restore", articleId: "a1" });
    const adapter = createFakeAdapter();

    await flushOfflineOutbox(store, adapter, "default_user");

    expect(adapter.sendCheckpoint).not.toHaveBeenCalled();
    expect(adapter.restoreArticle).toHaveBeenCalledTimes(1);
  });

  it("drops an undo when the article has since been finished elsewhere", async () => {
    const store = createMemoryStore();
    await enqueue(store, {
      type: "article.restore",
      articleId: "a1",
      expectedFinishedAt: 17,
    });
    const adapter = createFakeAdapter({
      restoreArticle: vi.fn(async () => {
        throw new ConvexError(STATUS_CHANGED);
      }),
    });

    const result = await flushOfflineOutbox(store, adapter, "default_user");

    expect(adapter.restoreArticle).toHaveBeenCalledWith({
      articleId: "a1",
      expectedFinishedAt: 17,
    });
    expect(result).toMatchObject({ error: null, remaining: [] });
  });

  it("keeps every write when the session has ended, and after signing out", async () => {
    const store = createMemoryStore();
    await enqueue(store, noteCreate("n1", "First"));
    await enqueue(store, highlightCreate("h1"));
    const adapter = createFakeAdapter({
      createNote: vi.fn(async () => {
        throw new ConvexError(SIGN_IN);
      }),
    });

    await flushOfflineOutbox(store, adapter, "default_user");
    await store.clearLibrary();

    expect(adapter.createHighlight).not.toHaveBeenCalled();
    expect(await store.listOutbox()).toHaveLength(2);
  });
});
