/// <reference types="vite/client" />
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadataContext } from "../test/metadata";
import { secondReaderTest } from "../test/owner";
import { api, internal } from "./_generated/api";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

type Reader = Awaited<ReturnType<typeof secondReaderTest>>["owner"];

async function wholeManifest(reader: Reader, numItems = 25) {
  const entries = [];
  let cursor: string | null = null;
  while (true) {
    const page: FunctionReturnType<typeof api.offlineSync.manifest> =
      await reader.query(api.offlineSync.manifest, {
        paginationOpts: { numItems, cursor },
      });
    entries.push(...page.page);
    if (page.isDone) return entries;
    cursor = page.continueCursor;
  }
}

const essay = {
  userId: "default_user",
  guid: "https://example.com/essay",
  url: "https://example.com/essay",
  title: "Essay",
  content: "Sentence one.",
  contentHtml: "<p>Sentence one.</p>",
  extractionStatus: "extracted" as const,
  annotationStatus: "annotated" as const,
  createdAt: 1000,
};

const book = (index: number) => ({
  ...essay,
  guid: `upload:${index}`,
  url: `upload:${index}`,
  title: `Book ${index}`,
  content: undefined,
  contentHtml: undefined,
  annotationStatus: "skipped" as const,
  bookUnitCount: 2,
  bookOutline: [
    { title: "Part 1", minutes: 10 },
    { title: "Part 2", minutes: 10 },
  ],
  createdAt: 1000 + index,
});

describe("offlineSync", () => {
  it("lists unread articles and unfinished books while excluding finished items and licensed Bible passages", async () => {
    const { t, owner, reader, readerLibraryId } =
      await secondReaderTest(modules);

    const ids = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      await ctx.db.insert("userSettings", {
        userId: "default_user",
        bibleEnabled: true,
        updatedAt: 900,
      });
      const unreadArticle = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "https://example.com/unread",
        url: "https://example.com/unread",
        title: "Unread Essay",
        content: "Body text for unread essay.",
        contentHtml: "<p>Body text for unread essay.</p>",
        wordCount: 300,
        estimatedReadMinutes: 2,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 1000,
      });
      const finishedArticle = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "https://example.com/done",
        url: "https://example.com/done",
        title: "Finished Essay",
        content: "Already read.",
        contentHtml: "<p>Already read.</p>",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        finishedAt: 2000,
        createdAt: 1100,
      });
      const licensedBible = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "bible:romans-8:niv",
        url: "bible:romans-8:niv",
        title: "Romans 8 (NIV)",
        content: "WEB study source text",
        contentHtml: "<p>WEB study source text</p>",
        extractionStatus: "extracted",
        annotationStatus: "skipped",
        bible: {
          reference: "Romans 8",
          translation: "web",
          copyright: "Licensed",
          displayVersionId: 111,
          displayVersionName: "NIV",
        },
        createdAt: 1200,
      });
      const publicBible = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "bible:psalm-23:web",
        url: "bible:psalm-23:web",
        title: "Psalm 23 (WEB)",
        content: "The Lord is my shepherd.",
        contentHtml: "<p>The Lord is my shepherd.</p>",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        bible: {
          reference: "Psalm 23",
          translation: "web",
          copyright: "Public Domain",
        },
        createdAt: 1250,
      });
      const bookArticle = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "upload:systems",
        url: "upload:systems",
        title: "Systems Book",
        extractionStatus: "extracted",
        annotationStatus: "skipped",
        bookUnitCount: 2,
        bookOutline: [
          { title: "Part 1", minutes: 10 },
          { title: "Part 2", minutes: 12 },
        ],
        createdAt: 1300,
      });
      await ctx.db.insert("books", {
        userId: "default_user",
        articleId: bookArticle,
        unitCount: 2,
        finishedThrough: 0,
        furthestUnit: 1,
        furthestScroll: 35,
        furthestParagraph: 4,
        finished: false,
        lastReadAt: 1500,
        createdAt: 1300,
      });
      const otherReaderArticle = await ctx.db.insert("articles", {
        userId: readerLibraryId,
        guid: "https://example.com/other",
        url: "https://example.com/other",
        title: "Other Reader Article",
        content: "Private text.",
        contentHtml: "<p>Private text.</p>",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 1400,
      });
      return {
        unreadArticle,
        finishedArticle,
        licensedBible,
        publicBible,
        bookArticle,
        otherReaderArticle,
      };
    });

    const entries = await wholeManifest(owner);
    const returnedIds = entries.map((entry) => entry._id);
    expect(returnedIds).toContain(ids.unreadArticle);
    expect(returnedIds).toContain(ids.bookArticle);
    expect(returnedIds).not.toContain(ids.finishedArticle);
    expect(returnedIds).not.toContain(ids.licensedBible);
    expect(returnedIds).not.toContain(ids.otherReaderArticle);

    const publicBibleBundle = await owner.query(api.offlineSync.articleBundle, {
      articleId: ids.publicBible,
    });
    expect(publicBibleBundle?.article.title).toBe("Psalm 23 (WEB)");

    const bookEntry = entries.find((entry) => entry._id === ids.bookArticle);
    expect(bookEntry?.isBook).toBe(true);
    expect(bookEntry?.bookProgress?.nextUnit).toBe(1);
    expect(bookEntry?.bookProgress?.scroll).toBe(35);
  });

  it("lists an old unfinished book behind a long shelf of finished ones", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const reading = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      const addBook = async (index: number, finished: boolean) => {
        const articleId = await ctx.db.insert("articles", {
          userId: "default_user",
          guid: `upload:${index}`,
          url: `upload:${index}`,
          title: `Book ${index}`,
          extractionStatus: "extracted",
          annotationStatus: "skipped",
          bookUnitCount: 1,
          bookOutline: [{ title: "Part 1", minutes: 10 }],
          finishedAt: finished ? 2000 : undefined,
          createdAt: 1000 + index,
        });
        await ctx.db.insert("books", {
          userId: "default_user",
          articleId,
          unitCount: 1,
          finishedThrough: -1,
          furthestUnit: 0,
          furthestScroll: 10,
          finished,
          createdAt: 1000 + index,
        });
        return articleId;
      };
      const first = await addBook(0, false);
      for (let index = 1; index <= 51; index++) await addBook(index, true);
      return first;
    });

    expect((await wholeManifest(owner)).map((entry) => entry._id)).toEqual([
      reading,
    ]);
  });

  it("loads complete article and book unit bundles, blocks licensed Bible and cross-reader reads", async () => {
    const { t, owner, reader, readerLibraryId } =
      await secondReaderTest(modules);

    const ids = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      await ctx.db.insert("userSettings", {
        userId: "default_user",
        bibleEnabled: true,
        updatedAt: 900,
      });
      const articleId = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "https://example.com/a1",
        url: "https://example.com/a1",
        title: "Deep Essay",
        content: "Paragraph one. Paragraph two.",
        contentHtml: "<p>Paragraph one.</p><p>Paragraph two.</p>",
        wordCount: 400,
        estimatedReadMinutes: 2,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 1000,
      });
      await ctx.db.insert("annotations", {
        articleId,
        userId: "default_user",
        type: "context",
        anchorText: "Paragraph one",
        anchorStartOffset: 0,
        anchorEndOffset: 13,
        content: "Context note",
        relevanceScore: 0.9,
        wasViewed: false,
        wasDismissed: false,
        createdAt: 1001,
      });
      await ctx.db.insert("highlights", {
        articleId,
        userId: "default_user",
        kind: "highlight",
        color: "yellow",
        text: "Paragraph two",
        paragraphIndex: 1,
        createdAt: 1002,
      });
      await ctx.db.insert("userNotes", {
        articleId,
        userId: "default_user",
        selectedText: "Paragraph one",
        content: "<p>My full offline note body</p>",
        contentPlain: "My full offline note body",
        createdAt: 1003,
        updatedAt: 1003,
      });
      await ctx.db.insert("companionThreads", {
        articleId,
        userId: "default_user",
        mode: "explain",
        selection: "Paragraph one",
        turns: [
          { role: "user", content: "Explain this" },
          { role: "assistant", content: "Here is an explanation." },
        ],
        keptAt: 1004,
        createdAt: 1004,
        updatedAt: 1004,
      });
      const licensedId = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "bible:john-1:esv",
        url: "bible:john-1:esv",
        title: "John 1 (ESV)",
        content: "WEB source",
        contentHtml: "<p>WEB source</p>",
        extractionStatus: "extracted",
        annotationStatus: "skipped",
        bible: {
          reference: "John 1",
          translation: "web",
          copyright: "Crossway",
          displayVersionId: 59,
          displayVersionName: "ESV",
        },
        createdAt: 1005,
      });
      const bookId = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "upload:book1",
        url: "upload:book1",
        title: "Offline Book",
        extractionStatus: "extracted",
        annotationStatus: "skipped",
        bookUnitCount: 1,
        bookOutline: [{ title: "Chapter 1", minutes: 8 }],
        createdAt: 1006,
      });
      await ctx.db.insert("books", {
        userId: "default_user",
        articleId: bookId,
        unitCount: 1,
        finishedThrough: -1,
        furthestUnit: 0,
        furthestScroll: 20,
        finished: false,
        createdAt: 1006,
      });
      await ctx.db.insert("bookUnits", {
        userId: "default_user",
        articleId: bookId,
        index: 0,
        title: "Chapter 1",
        content: "Chapter one text",
        contentHtml: "<p>Chapter one text</p>",
        wordCount: 1500,
        estimatedReadMinutes: 8,
        annotationStatus: "annotated",
      });
      await ctx.db.insert("highlights", {
        articleId: bookId,
        userId: "default_user",
        kind: "underline",
        color: "cobalt",
        text: "Chapter one",
        unitIndex: 0,
        createdAt: 1007,
      });
      return { articleId, licensedId, bookId };
    });

    const bundle = await owner.query(api.offlineSync.articleBundle, {
      articleId: ids.articleId,
    });
    expect(bundle).not.toBeNull();
    expect(bundle?.article.title).toBe("Deep Essay");
    expect(bundle?.annotations).toHaveLength(1);
    expect(bundle?.highlights).toHaveLength(1);
    expect(bundle?.notes).toHaveLength(1);
    expect(bundle?.notes[0]?.content).toBe("<p>My full offline note body</p>");
    expect(bundle?.threads).toHaveLength(1);
    expect(bundle?.threads[0]?.turns).toHaveLength(2);

    expect(
      await owner.query(api.offlineSync.articleBundle, {
        articleId: ids.licensedId,
      }),
    ).toBeNull();

    expect(
      await reader.query(api.offlineSync.articleBundle, {
        articleId: ids.articleId,
      }),
    ).toBeNull();

    const bookBundle = await owner.query(api.offlineSync.articleBundle, {
      articleId: ids.bookId,
    });
    expect(bookBundle?.isBook).toBe(true);
    expect(bookBundle?.bookOutline).toHaveLength(1);

    const unitBundle = await owner.query(api.offlineSync.bookUnitBundle, {
      articleId: ids.bookId,
      unitIndex: 0,
    });
    expect(unitBundle?.unitTitle).toBe("Chapter 1");
    expect(unitBundle?.contentHtml).toBe("<p>Chapter one text</p>");
    expect(unitBundle?.highlights).toHaveLength(1);

    expect(
      await reader.query(api.offlineSync.bookUnitBundle, {
        articleId: ids.bookId,
        unitIndex: 0,
      }),
    ).toBeNull();
  });

  it("deduplicates highlight and note creation by clientKey for idempotent offline sync", async () => {
    const { t, owner } = await secondReaderTest(modules);

    const articleId = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      return ctx.db.insert("articles", {
        userId: "default_user",
        guid: "https://example.com/idempotent",
        url: "https://example.com/idempotent",
        title: "Idempotent Test",
        content: "Sentence one.",
        contentHtml: "<p>Sentence one.</p>",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 1000,
      });
    });

    const firstMark = await owner.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      color: "yellow",
      text: "Sentence one.",
      clientKey: "mark-key-1",
    });
    const duplicateMark = await owner.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      color: "yellow",
      text: "Sentence one.",
      clientKey: "mark-key-1",
    });
    expect(duplicateMark).toBe(firstMark);

    const marks = await owner.query(api.highlights.listByArticle, {
      articleId,
    });
    expect(marks).toHaveLength(1);

    const firstNote = await owner.mutation(api.userNotes.create, {
      articleId,
      selectedText: "Sentence one.",
      content: "<p>Offline draft</p>",
      contentPlain: "Offline draft",
      clientKey: "note-key-1",
    });
    const duplicateNote = await owner.mutation(api.userNotes.create, {
      articleId,
      selectedText: "Sentence one.",
      content: "<p>Offline draft</p>",
      contentPlain: "Offline draft",
      clientKey: "note-key-1",
    });
    expect(duplicateNote).toBe(firstNote);

    const notes = await owner.query(api.userNotes.listByArticle, { articleId });
    expect(notes).toHaveLength(1);
  });

  it("lists every unfinished book, however many there are", async () => {
    const { t, owner } = await secondReaderTest(modules);
    await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      for (let index = 0; index < 60; index++)
        await ctx.db.insert("books", {
          userId: "default_user",
          articleId: await ctx.db.insert("articles", book(index)),
          unitCount: 2,
          finishedThrough: -1,
          furthestUnit: -1,
          furthestScroll: 0,
          finished: false,
          createdAt: 1000 + index,
        });
      await ctx.db.insert("articles", essay);
    });

    const titles = (await wholeManifest(owner)).map((entry) => entry.title);

    expect(new Set(titles).size).toBe(61);
    expect(titles).toContain("Book 0");
    expect(titles).toContain("Essay");
  });

  it("gives an item a new version when a note, highlight or kept answer changes", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const articleId = await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("articles", essay),
    );
    const version = async () =>
      (await wholeManifest(owner))[0]?.contentVersion as string;
    const seen = [await version()];
    const changed = async () => {
      const next = await version();
      expect(seen).not.toContain(next);
      seen.push(next);
    };

    const highlightId = await owner.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      color: "yellow",
      text: "Sentence one.",
    });
    await changed();
    await owner.mutation(api.highlights.setColor, {
      highlightId,
      color: "pink",
    });
    await changed();
    const noteId = await owner.mutation(api.userNotes.create, {
      articleId,
      selectedText: "Sentence one.",
      content: "<p>First</p>",
      contentPlain: "First",
    });
    await changed();
    await owner.mutation(api.userNotes.update, {
      noteId,
      content: "<p>Second</p>",
      contentPlain: "Second",
    });
    await changed();
    await owner.mutation(api.userNotes.remove, { noteId });
    await changed();
    await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("companionThreads", {
        articleId,
        userId: "default_user",
        mode: "explain",
        selection: "Sentence one.",
        turns: [{ role: "assistant", content: "An answer." }],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await changed();
  });

  it("keeps the version when a change does not reach the offline copy", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const { articleId, annotationId, noteId } = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      const articleId = await ctx.db.insert("articles", essay);
      return {
        articleId,
        annotationId: await ctx.db.insert("annotations", {
          articleId,
          userId: "default_user",
          type: "context",
          anchorText: "Sentence",
          anchorStartOffset: 0,
          anchorEndOffset: 8,
          content: "Context",
          relevanceScore: 0.9,
          wasViewed: false,
          wasDismissed: false,
          createdAt: 1,
        }),
        noteId: await ctx.db.insert("userNotes", {
          articleId,
          userId: "default_user",
          selectedText: "Sentence",
          content: "<p>Note</p>",
          contentPlain: "Note",
          createdAt: 1,
          updatedAt: 1,
        }),
      };
    });
    const before = (await wholeManifest(owner))[0]?.contentVersion;

    await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      await ctx.db.patch(annotationId, { wasViewed: true });
      await ctx.db.patch(noteId, { embedding: [1, 2], embeddedAt: 5 });
      await ctx.db.patch(articleId, { embeddedAt: 5 });
    });

    expect((await wholeManifest(owner))[0]?.contentVersion).toBe(before);
  });

  it("names the one part of a book that changed", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const articleId = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      const articleId = await ctx.db.insert("articles", book(1));
      for (const index of [0, 1])
        await ctx.db.insert("bookUnits", {
          userId: "default_user",
          articleId,
          index,
          title: `Part ${index + 1}`,
          content: "Text",
          contentHtml: "<p>Text</p>",
          wordCount: 1,
          estimatedReadMinutes: 1,
          annotationStatus: "annotated",
        });
      return articleId;
    });
    await owner.mutation(api.highlights.create, {
      articleId,
      unitIndex: 1,
      kind: "highlight",
      color: "yellow",
      text: "Text",
    });

    const bundle = await owner.query(api.offlineSync.articleBundle, {
      articleId,
    });
    expect(bundle?.unitRevisions).toEqual([{ unitIndex: 1, revision: 1 }]);
    const part = (unitIndex: number) =>
      owner.query(api.offlineSync.bookUnitBundle, { articleId, unitIndex });
    expect((await part(0))?.revision).toBe(0);
    expect((await part(1))?.revision).toBe(1);
  });

  it("moves a part's version once for one save and again for the next", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const articleId = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      const articleId = await ctx.db.insert("articles", book(1));
      await ctx.db.insert("bookUnits", {
        userId: "default_user",
        articleId,
        index: 0,
        title: "Part 1",
        content: "Text",
        contentHtml: "<p>Text</p>",
        wordCount: 1,
        estimatedReadMinutes: 1,
        annotationStatus: "annotated",
      });
      return articleId;
    });
    const mark = (text: string) => ({
      userId: "default_user",
      articleId,
      unitIndex: 0,
      kind: "highlight" as const,
      color: "yellow" as const,
      text,
      createdAt: 1,
    });
    const revision = async () =>
      (
        await owner.query(api.offlineSync.bookUnitBundle, {
          articleId,
          unitIndex: 0,
        })
      )?.revision;

    await t.run(async (rawCtx) => {
      const { db } = metadataContext(rawCtx);
      for (const text of ["one", "two", "three"])
        await db.insert("highlights", mark(text));
    });
    expect(await revision()).toBe(1);
    await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("highlights", mark("four")),
    );
    expect(await revision()).toBe(2);
  });

  it("moves the version of an older article that has no card yet", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const [articleId, othersId] = await t.run(async (ctx) => [
      await ctx.db.insert("articles", essay),
      await ctx.db.insert("articles", { ...essay, userId: "someone_else" }),
    ]);
    await owner.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      color: "yellow",
      text: "Sentence one.",
    });
    await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("highlights", {
        userId: "default_user",
        articleId: othersId,
        kind: "highlight",
        color: "yellow",
        text: "Sentence one.",
        createdAt: 1,
      }),
    );
    expect(
      (await t.run((ctx) => ctx.db.query("offlineRevisions").collect())).map(
        ({ userId, articleId, revision }) => ({ userId, articleId, revision }),
      ),
    ).toEqual([{ userId: "default_user", articleId, revision: 1 }]);
  });

  it("forgets an article's versions when the article is deleted", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const articleId = await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("articles", essay),
    );
    const highlightId = await owner.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      color: "yellow",
      text: "Sentence one.",
    });
    await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      await ctx.db.delete(articleId);
      await ctx.db.delete(highlightId);
    });
    expect(
      await t.run((ctx) => ctx.db.query("offlineRevisions").collect()),
    ).toEqual([]);
  });

  it("pages the notes of an article that holds more than one answer can carry", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    const words = "x".repeat(90_000);
    const articleId = await t.run(async (rawCtx) => {
      const ctx = metadataContext(rawCtx);
      const articleId = await ctx.db.insert("articles", essay);
      for (let index = 0; index < 30; index++)
        await ctx.db.insert("userNotes", {
          articleId,
          userId: "default_user",
          selectedText: String(index),
          content: `<p>${words}</p>`,
          contentPlain: words,
          createdAt: index,
          updatedAt: index,
        });
      return articleId;
    });

    const bundle = await owner.query(api.offlineSync.articleBundle, {
      articleId,
      paged: true,
    });
    expect(bundle?.marginaliaComplete).toBe(false);
    expect(bundle?.notes.length).toBeLessThan(30);

    const unpaged = await owner.query(api.offlineSync.articleBundle, {
      articleId,
    });
    expect(unpaged?.marginaliaComplete).toBe(true);
    expect(unpaged?.notes).toHaveLength(30);

    const found: string[] = [];
    let cursor: string | null = null;
    while (true) {
      const args: FunctionArgs<typeof api.offlineSync.marginaliaPage> = {
        articleId,
        kind: "notes",
        paginationOpts: { numItems: 12, cursor },
      };
      const page: FunctionReturnType<typeof api.offlineSync.marginaliaPage> =
        await owner.query(api.offlineSync.marginaliaPage, args);
      for (const note of page.page)
        if ("selectedText" in note) found.push(note.selectedText);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(new Set(found).size).toBe(30);

    const other = await reader.query(api.offlineSync.marginaliaPage, {
      articleId,
      kind: "notes",
      paginationOpts: { numItems: 12, cursor: null },
    });
    expect(other).toMatchObject({ page: [], isDone: true });
  });

  it("offers a picture only to the reader whose article shows it", async () => {
    const { t, readerLibraryId } = await secondReaderTest(modules);
    const articleId = await t.run((rawCtx) =>
      metadataContext(rawCtx).db.insert("articles", {
        ...essay,
        contentHtml: '<img src="https://cdn.example.com/a.png?w=1&amp;h=2">',
      }),
    );
    const shows = (userId: string, url: string) =>
      t.query(internal.offlineSync.showsImage, { userId, articleId, url });
    const url = "https://cdn.example.com/a.png?w=1&h=2";
    expect(await shows("default_user", url)).toBe(true);
    expect(await shows("default_user", "https://cdn.example.com/b.png")).toBe(
      false,
    );
    expect(await shows(readerLibraryId, url)).toBe(false);
  });
});
