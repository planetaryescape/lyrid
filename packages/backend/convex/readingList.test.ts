import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addReader,
  ownerTest,
  readerTest,
  secondReaderTest,
} from "../test/owner";
import { api } from "./_generated/api";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

describe("saved list imports", () => {
  it("fills a failed link once and keeps the original notes, shelf and folder", async () => {
    vi.useFakeTimers();
    const { owner, reader, t } = await secondReaderTest(modules);
    await reader.mutation(api.readingList.importBatch, {
      source: "Pocket",
      entries: [
        {
          url: "https://example.org/the-ferry",
          folder: "Places",
          note: "Read the last line twice.",
        },
      ],
    });
    const item = await t.run((ctx) => ctx.db.query("articles").first());
    if (!item) throw new Error("Missing article");
    const articleId = item._id;
    const args = {
      articleId,
      title: "Morning crossing",
      text: "Fish & chips.\r\n\nThe <boat> returns.",
    };
    await expect(
      reader.mutation(api.articleExtraction.saveText, args),
    ).rejects.toThrow(/already|pending|loading/);
    await t.run((ctx) =>
      ctx.db.patch(articleId, {
        extractionStatus: "failed",
        extractionFailure: "exhausted",
      }),
    );
    await expect(
      owner.mutation(api.articleExtraction.saveText, args),
    ).rejects.toThrow(/not found/);
    await expect(
      reader.mutation(api.articleExtraction.saveText, {
        ...args,
        text: "  \n ",
      }),
    ).rejects.toThrow(/Paste/);
    await expect(
      reader.mutation(api.articleExtraction.saveText, {
        ...args,
        text: "🙂".repeat(115000),
      }),
    ).rejects.toThrow(/too long/);
    await reader.mutation(api.articleExtraction.saveText, args);
    const saved = await reader.query(api.readerBootstrap.get, { articleId });
    expect(saved?.article).toMatchObject({
      title: "Morning crossing",
      url: "https://example.org/the-ferry",
      readingList: { source: "Pocket", folder: "Places" },
      content: "Fish & chips.\n\nThe <boat> returns.",
      contentHtml: "<p>Fish &amp; chips.</p><p>The &lt;boat&gt; returns.</p>",
      extractionStatus: "extracted",
      annotationStatus: "deferred",
      wordCount: 6,
    });
    await expect(
      reader.mutation(api.articleExtraction.saveText, {
        ...args,
        text: "Earlier tab",
      }),
    ).rejects.toThrow(/already/);
    await t.run(async (ctx) => {
      expect((await ctx.db.query("userNotes").unique())?.contentPlain).toBe(
        "Read the last line twice.",
      );
      expect((await ctx.db.query("savedArticles").unique())?.articleId).toBe(
        articleId,
      );
      const updated = await ctx.db.get(articleId);
      expect(updated?.extractionFailure).toBeUndefined();
      expect(updated?.libraryIndex?.status).toBe("pending");
    });
  });
  it("waits for readable text before starting marginalia", async () => {
    vi.useFakeTimers();
    const t = await ownerTest(modules);
    await t.mutation(api.readingList.importBatch, {
      source: "Bookmarks",
      entries: [{ url: "https://slow.example.org" }],
    });
    const article = await t.run((ctx) => ctx.db.query("articles").first());
    if (!article) throw new Error("Missing saved article");
    expect(
      await t.mutation(api.articles.annotateAhead, {
        articleIds: [article._id],
      }),
    ).toBe(0);
    expect(
      (await t.run((ctx) => ctx.db.get(article._id)))?.annotationStatus,
    ).toBe("deferred");
  });
  it("keeps the original note and archive choice when a batch is repeated", async () => {
    vi.useFakeTimers();
    const t = await ownerTest(modules);
    const input = {
      source: "Pocket",
      entries: [
        {
          url: "https://example.org/page/#a",
          title: "An essay",
          folder: "Later",
          tags: ["Rivers"],
          note: "<water>",
        },
        {
          url: "https://example.org/page?x=1",
          archived: true,
          savedAt: 1600000000000,
        },
        { url: "file:///no" },
      ],
    };
    expect(await t.mutation(api.readingList.importBatch, input)).toEqual({
      added: 2,
      existing: 0,
      skipped: 1,
    });
    expect(
      await t.mutation(api.readingList.importBatch, {
        source: "CSV",
        entries: [
          { url: "https://example.org/page", archived: true, note: "Replace" },
        ],
      }),
    ).toEqual({ added: 0, existing: 1, skipped: 0 });
    await t.run(async (ctx) => {
      const articles = await ctx.db.query("articles").collect();
      expect(articles).toHaveLength(2);
      const article = articles.find((row) => row.title === "An essay");
      expect(article?.finishedAt).toBeUndefined();
      expect(article?.readingList).toMatchObject({
        source: "Pocket",
        folder: "Later",
        tags: ["Rivers"],
      });
      expect(article?.annotationStatus).toBe("deferred");
      expect(articles.find((row) => row.url.endsWith("?x=1"))?.finishedAt).toBe(
        1600000000000,
      );
      expect(await ctx.db.query("savedArticles").collect()).toHaveLength(2);
      const notes = await ctx.db.query("userNotes").collect();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({
        articleId: article?._id,
        contentPlain: "<water>",
      });
      expect(notes[0].content).toContain("&lt;water&gt;");
    });
  });
  it("isolates readers and rejects overlong batches before they can write", async () => {
    vi.useFakeTimers();
    const t = readerTest(modules);
    const a = await addReader(t, { email: "a@example.test" });
    const b = await addReader(t, { email: "b@example.test" });
    const args = {
      source: "Bookmarks",
      entries: [{ url: "https://example.org/" }],
    };
    for (const reader of [a, b]) {
      expect(
        await reader.client.mutation(api.readingList.importBatch, args),
      ).toMatchObject({ added: 1 });
    }
    await expect(
      a.client.mutation(api.readingList.importBatch, {
        ...args,
        entries: Array(9).fill(args.entries[0]),
      }),
    ).rejects.toThrow(/smaller batch/);
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("articles").collect()).length,
      ),
    ).toBe(2);
  });
});
