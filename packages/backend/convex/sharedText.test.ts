/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadataContext } from "../test/metadata";
import { runScheduled, secondReaderTest } from "../test/owner";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hasText } from "./lib/sharedText";
import "./lib/sharedTextTriggers";

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const TEXT = "Sourdough starters reward patience and warm kitchens.";
const HTML = "<p>Sourdough starters reward patience and warm kitchens.</p>";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Fields {
  content?: string;
  contentHtml?: string;
  bible?: { reference: string; translation: string; copyright: string };
}

async function fixture() {
  const f = await secondReaderTest(modules);
  const entry = (userId: string, fields: Fields = {}) => ({
    userId,
    guid: `guid-${userId}-${Math.random()}`,
    url: `https://example.com/${userId}/${Math.random()}`,
    title: `Title given by ${userId}`,
    content: TEXT,
    contentHtml: HTML,
    estimatedReadMinutes: 7,
    extractionStatus: "extracted" as const,
    annotationStatus: "annotated" as const,
    createdAt: 1,
    ...fields,
  });
  const add = (userId: string, fields?: Fields) =>
    f.t.run((ctx) =>
      metadataContext(ctx).db.insert("articles", entry(userId, fields)),
    );
  const addOld = (userId: string, fields?: Fields) =>
    f.t.run((ctx) => ctx.db.insert("articles", entry(userId, fields)));
  const stored = (articleId: Id<"articles">) =>
    f.t.run((ctx) => ctx.db.get("articles", articleId));
  const texts = () => f.t.run((ctx) => ctx.db.query("sharedTexts").collect());
  const change = (articleId: Id<"articles">, fields: Fields) =>
    f.t.run((ctx) =>
      metadataContext(ctx).db.patch("articles", articleId, fields),
    );
  const remove = (articleId: Id<"articles">) =>
    f.t.run((ctx) => metadataContext(ctx).db.delete("articles", articleId));
  const unit = (userId: string, articleId: Id<"articles">, html = HTML) =>
    f.t.run((ctx) =>
      metadataContext(ctx).db.insert("bookUnits", {
        userId,
        articleId,
        index: 0,
        title: "Part one",
        content: TEXT,
        contentHtml: html,
        wordCount: 7,
        estimatedReadMinutes: 1,
        annotationStatus: "deferred",
      }),
    );
  return {
    ...f,
    second: f.readerLibraryId,
    add,
    addOld,
    stored,
    texts,
    change,
    remove,
    unit,
  };
}

describe("a text that one reader has", () => {
  it("stays on their entry", async () => {
    const f = await fixture();
    const id = await f.add(OWNER);
    expect(await f.stored(id)).toMatchObject({
      content: TEXT,
      contentHtml: HTML,
    });
    expect((await f.stored(id))?.bodyId).toBeUndefined();
    expect(await f.texts()).toEqual([]);
  });
});

describe("a text that two readers have", () => {
  it("is stored once, and each reader reads it through their own entry", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);

    const texts = await f.texts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({
      kind: "articles",
      content: TEXT,
      contentHtml: HTML,
    });
    for (const id of [first, second]) {
      const row = await f.stored(id);
      expect(row?.bodyId).toBe(texts[0]._id);
      expect(row?.content).toBeUndefined();
      expect(row?.contentHtml).toBeUndefined();
    }
    expect(
      await f.owner.query(api.articles.getById, { articleId: first }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML, userId: OWNER });
    expect(
      await f.reader.query(api.articles.getById, { articleId: second }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML, userId: f.second });
  });

  it("reaches the unread, feed and annotated lists whole, without the storage fields", async () => {
    const f = await fixture();
    const feedId = await f.t.run((ctx) =>
      ctx.db.insert("feeds", {
        userId: OWNER,
        url: "https://example.com/feed.xml",
        title: "Bakery",
        isActive: true,
        createdAt: Date.now(),
      }),
    );
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(first, { feedId, annotationStatus: "annotated" });
      await ctx.db.patch(second, { annotationStatus: "annotated" });
    });
    for (const who of ["owner", "reader"] as const) {
      for (const rows of [
        await f[who].query(api.articles.listUnread, {}),
        await f[who].query(api.articles.listAnnotated, {}),
      ]) {
        expect(rows[0]).toMatchObject({ content: TEXT, contentHtml: HTML });
        expect(rows[0]).not.toHaveProperty("bodyId");
        expect(rows[0]).not.toHaveProperty("textHash");
        expect(rows[0]).not.toHaveProperty("searchWords");
      }
    }
    const [byFeed] = await f.owner.query(api.articles.listByFeed, { feedId });
    expect(byFeed).toMatchObject({ content: TEXT, contentHtml: HTML });
    expect(byFeed).not.toHaveProperty("bodyId");
    expect(byFeed).not.toHaveProperty("textHash");
    expect(byFeed).not.toHaveProperty("searchWords");
  });

  it("never opens one reader's entry to the other", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    expect(
      await f.reader.query(api.articles.getById, { articleId: first }),
    ).toBeNull();
    expect(
      await f.owner.query(api.articles.getById, { articleId: second }),
    ).toBeNull();
  });

  it("is found by each reader's search, as their own entry only", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    const find = (who: "owner" | "reader") =>
      f[who].query(api.titleSearch.matchText, { query: "sourdough kitchens" });
    expect((await find("owner")).map((hit) => hit.articleId)).toEqual([first]);
    expect((await find("reader")).map((hit) => hit.articleId)).toEqual([
      second,
    ]);
  });

  it("is found when texts that only another reader has match the same words", async () => {
    const f = await fixture();
    for (let i = 0; i < 12; i += 1) {
      const fields = {
        content: `Sourdough kitchens, their copy ${i}.`,
        contentHtml: `<p>Sourdough kitchens, their copy ${i}.</p>`,
      };
      await f.add(f.second, fields);
      await f.add(f.second, fields);
    }
    const mine = await f.add(OWNER);
    await f.add(f.second);
    expect(await f.texts()).toHaveLength(13);
    const hits = await f.owner.query(api.titleSearch.matchText, {
      query: "sourdough kitchens",
    });
    expect(hits.map((hit) => hit.articleId)).toEqual([mine]);
  });

  it("keeps each word once for search, and only while the text is shared", async () => {
    const f = await fixture();
    const text = {
      content: "Rye rye bread.\nRye bread keeps.",
      contentHtml: "<p>Rye rye bread.</p><p>Rye bread keeps.</p>",
    };
    const first = await f.add(OWNER, text);
    expect((await f.stored(first))?.searchWords).toBeUndefined();
    const second = await f.add(f.second, text);
    for (const id of [first, second])
      expect((await f.stored(id))?.searchWords).toBe("rye bread keeps");
    const found = await f.owner.query(api.titleSearch.matchText, {
      query: "bread kee",
    });
    expect(found.map((hit) => hit.articleId)).toEqual([first]);
    expect(
      await f.owner.query(api.articles.getById, { articleId: first }),
    ).not.toHaveProperty("searchWords");

    await f.change(second, {
      content: "Rye bread goes stale.",
      contentHtml: "<p>Rye bread goes stale.</p>",
    });
    expect((await f.stored(second))?.searchWords).toBeUndefined();
  });

  it("shows its pictures to each of its readers for the offline copy", async () => {
    const f = await fixture();
    const url = "https://cdn.example.com/loaf.png";
    const text = { content: TEXT, contentHtml: `${HTML}<img src="${url}">` };
    const first = await f.add(OWNER, text);
    const second = await f.add(f.second, text);
    expect(await f.texts()).toHaveLength(1);
    const shows = (userId: string, articleId: Id<"articles">) =>
      f.t.query(internal.offlineSync.showsImage, { userId, articleId, url });
    expect(await shows(OWNER, first)).toBe(true);
    expect(await shows(f.second, second)).toBe(true);
    expect(await shows(f.second, first)).toBe(false);
  });

  it("is joined by a third entry without another copy", async () => {
    const f = await fixture();
    await f.add(OWNER);
    await f.add(f.second);
    const third = await f.add(OWNER);
    const texts = await f.texts();
    expect(texts).toHaveLength(1);
    expect((await f.stored(third))?.bodyId).toBe(texts[0]._id);
  });

  it("stays apart when the page differs", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second, {
      contentHtml: `<article>${HTML}</article>`,
    });
    expect(await f.texts()).toEqual([]);
    expect((await f.stored(first))?.content).toBe(TEXT);
    expect((await f.stored(second))?.content).toBe(TEXT);
  });

  it("gives a reader their own copy again when their text changes", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.change(second, {
      content: `${TEXT} A correction.`,
      contentHtml: `${HTML}<p>A correction.</p>`,
    });

    expect(await f.stored(second)).toMatchObject({
      content: `${TEXT} A correction.`,
      contentHtml: `${HTML}<p>A correction.</p>`,
    });
    expect((await f.stored(second))?.bodyId).toBeUndefined();
    expect(
      await f.owner.query(api.articles.getById, { articleId: first }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML });
    expect(await f.texts()).toHaveLength(1);
  });

  it("refuses a write of the text without the page, or the page without the text", async () => {
    const f = await fixture();
    await f.add(OWNER);
    const second = await f.add(f.second);
    await expect(f.change(second, { content: "Other words." })).rejects.toThrow(
      "Write the text and the page of an entry together",
    );
    await expect(
      f.change(second, { contentHtml: "<p>Other words.</p>" }),
    ).rejects.toThrow("Write the text and the page of an entry together");
    expect(
      await f.reader.query(api.articles.getById, { articleId: second }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML });
  });

  it("is deleted with its last reader, not before", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.remove(second);
    expect(await f.texts()).toHaveLength(1);
    expect(
      await f.owner.query(api.articles.getById, { articleId: first }),
    ).toMatchObject({ content: TEXT });
    await f.remove(first);
    expect(await f.texts()).toEqual([]);
  });

  it("outlives a reader who deletes their account", async () => {
    const f = await fixture();
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.reader.mutation(api.account.deleteMine, { confirmation: "DELETE" });
    await runScheduled(f.t);

    expect(await f.stored(second)).toBeNull();
    expect(await f.texts()).toHaveLength(1);
    expect(
      await f.owner.query(api.articles.getById, { articleId: first }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML });
  });
});

describe("an entry whose text is being emptied", () => {
  it("counts as having no text, whatever it pointed at before", async () => {
    const f = await fixture();
    await f.add(OWNER);
    const second = await f.add(f.second);
    const row = await f.stored(second);
    expect(row && hasText(row)).toBe(true);
    expect(row && hasText({ ...row, content: "" })).toBe(false);
    await f.change(second, { content: "", contentHtml: "" });
    expect(await f.stored(second)).toMatchObject({ content: "" });
    expect((await f.stored(second))?.bodyId).toBeUndefined();
  });
});

describe("scripture", () => {
  it("is never stored for two readers at once", async () => {
    const f = await fixture();
    const bible = {
      reference: "John 1",
      translation: "KJV",
      copyright: "Public domain",
    };
    const first = await f.add(OWNER, { bible });
    const second = await f.add(f.second, { bible });
    expect(await f.texts()).toEqual([]);
    expect((await f.stored(first))?.content).toBe(TEXT);
    expect((await f.stored(second))?.content).toBe(TEXT);
  });
});

describe("a book part that two readers have", () => {
  it("is stored once and read by each through their own book", async () => {
    const f = await fixture();
    const mine = await f.add(OWNER, { content: undefined });
    const theirs = await f.add(f.second, { content: undefined });
    await f.unit(OWNER, mine);
    await f.unit(f.second, theirs);

    const texts = await f.texts();
    expect(texts).toHaveLength(1);
    expect(texts[0].kind).toBe("bookUnits");
    const part = await f.reader.query(api.books.unit, {
      articleId: theirs,
      index: 0,
    });
    expect(part).toMatchObject({ content: TEXT, contentHtml: HTML });
    expect(part).not.toHaveProperty("bodyId");
    expect(
      await f.reader.query(api.books.unit, { articleId: mine, index: 0 }),
    ).toBeNull();
  });

  it("is not mixed with an article of the same words", async () => {
    const f = await fixture();
    await f.add(OWNER);
    const book = await f.add(f.second, { content: undefined });
    await f.unit(f.second, book);
    expect(await f.texts()).toEqual([]);
  });
});

describe("texts saved before texts were shared", () => {
  it("are joined by the backfill, which is safe to run twice", async () => {
    const f = await fixture();
    const first = await f.addOld(OWNER);
    const second = await f.addOld(f.second);
    const alone = await f.addOld(OWNER, { content: "Nobody else has this." });
    const verse = await f.addOld(OWNER, {
      bible: { reference: "John 1", translation: "KJV", copyright: "None" },
    });
    for (let i = 0; i < 6; i += 1)
      await f.addOld(OWNER, { content: `Filler article number ${i}.` });
    expect(await f.texts()).toEqual([]);

    for (let run = 0; run < 2; run += 1) {
      await f.t.mutation(internal.sharedTextBackfill.run, {});
      await runScheduled(f.t);
      const texts = await f.texts();
      expect(texts).toHaveLength(1);
      expect((await f.stored(first))?.bodyId).toBe(texts[0]._id);
      expect((await f.stored(second))?.bodyId).toBe(texts[0]._id);
      expect((await f.stored(first))?.content).toBeUndefined();
      expect(await f.stored(alone)).toMatchObject({
        content: "Nobody else has this.",
      });
      expect((await f.stored(alone))?.bodyId).toBeUndefined();
      expect((await f.stored(verse))?.content).toBe(TEXT);
      expect((await f.stored(verse))?.textHash).toBeUndefined();
    }
    expect(
      await f.reader.query(api.articles.getById, { articleId: second }),
    ).toMatchObject({ content: TEXT, contentHtml: HTML });
  });
});
