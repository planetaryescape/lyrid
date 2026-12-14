/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadataContext } from "../test/metadata";
import { secondReaderTest } from "../test/owner";
import { api } from "./_generated/api";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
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

    const result = await owner.query(api.offlineSync.manifest, {
      paginationOpts: { numItems: 25, cursor: null },
    });
    const returnedIds = result.page.map((entry) => entry._id);
    expect(returnedIds).toContain(ids.unreadArticle);
    expect(returnedIds).toContain(ids.bookArticle);
    expect(returnedIds).not.toContain(ids.finishedArticle);
    expect(returnedIds).not.toContain(ids.licensedBible);
    expect(returnedIds).not.toContain(ids.otherReaderArticle);

    const publicBibleBundle = await owner.query(api.offlineSync.articleBundle, {
      articleId: ids.publicBible,
    });
    expect(publicBibleBundle?.article.title).toBe("Psalm 23 (WEB)");

    const bookEntry = result.page.find(
      (entry) => entry._id === ids.bookArticle,
    );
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

    const result = await owner.query(api.offlineSync.manifest, {
      paginationOpts: { numItems: 25, cursor: null },
    });
    expect(result.page.map((entry) => entry._id)).toEqual([reading]);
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
});
