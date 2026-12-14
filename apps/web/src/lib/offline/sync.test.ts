import { describe, expect, it, vi } from "vitest";
import { articleCard, bookUnitKey, type OfflineStore } from "./db";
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
    async putArticle(record) {
      articles.set(record.articleId, record);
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
    fetchManifestPage: vi.fn(
      async (): Promise<ManifestPage> => ({
        page: [],
        isDone: true,
        continueCursor: "",
      }),
    ),
    fetchArticleBundle: vi.fn(async () => null),
    fetchBookUnitBundle: vi.fn(async () => null),
    createHighlight: vi.fn(async () => "srv-h-1"),
    setHighlightColor: vi.fn(async () => {}),
    removeHighlight: vi.fn(async () => {}),
    createNote: vi.fn(async () => "srv-n-1"),
    updateNote: vi.fn(async () => {}),
    removeNote: vi.fn(async () => {}),
    archiveArticle: vi.fn(async () => {}),
    restoreArticle: vi.fn(async () => {}),
    sendCheckpoint: vi.fn(async () => {}),
    recordBookProgress: vi.fn(async () => {}),
    drainCheckpoints: vi.fn(async () => {}),
    cacheImageUrls: vi.fn(async () => {}),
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
            version: "book:2:0",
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
            version: "annotated:1:0",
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
    expect(adapter.cacheImageUrls).toHaveBeenCalledWith(
      ["https://storage.example/img1.png"],
      undefined,
    );
    expect(adapter.warmShellRoutes).toHaveBeenCalledTimes(1);
  });

  const entryFor = (
    id: string,
    version: string,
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
    version,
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

  it("refreshes only the parts around the new place when a book moves on", async () => {
    const store = createMemoryStore();
    await syncUnreadLibrary(
      store,
      library([entryFor("b1", "v1", { unit: 4, nextUnit: 4, units: 10 })]),
      "default_user",
      { now: 0 },
    );
    const moved = library([
      entryFor("b1", "v2", { unit: 5, nextUnit: 6, units: 10 }),
    ]);
    await syncUnreadLibrary(store, moved, "default_user", { now: 1000 });
    expect(
      vi.mocked(moved.fetchBookUnitBundle).mock.calls.map(([, unit]) => unit),
    ).toEqual([4, 5, 6, 7]);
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
    expect(adapter.cacheImageUrls).not.toHaveBeenCalled();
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
        throw new Error("Article not found");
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
        throw new Error(
          "The reading status changed. Refresh your library before restoring.",
        );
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
        throw new Error("Sign in to your private reader.");
      }),
    });

    await flushOfflineOutbox(store, adapter, "default_user");
    await store.clearLibrary();

    expect(adapter.createHighlight).not.toHaveBeenCalled();
    expect(await store.listOutbox()).toHaveLength(2);
  });
});
