/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { ownerTest, secondReaderTest } from "../test/owner";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ARTICLE_NOT_FOUND, HIGHLIGHT_NOT_FOUND } from "./lib/refusals";

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const EMBEDDING_DIMENSIONS = 1536;

async function fixture() {
  const fx = await secondReaderTest(modules);
  const { t, readerLibraryId } = fx;
  const seeded = await t.run(async (ctx) => {
    const article = (userId: string, guid: string) =>
      ctx.db.insert("articles", {
        userId,
        guid,
        url: `https://example.com/${guid}`,
        title: guid,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 1,
      });
    const ownerArticle = await article(OWNER, "owner-article");
    const readerArticle = await article(readerLibraryId, "reader-article");
    const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
      Math.sin(i),
    );
    const mark = (
      userId: string,
      articleId: Id<"articles">,
      text: string,
      createdAt: number,
      kind: "highlight" | "underline" = "highlight",
    ) =>
      ctx.db.insert("highlights", {
        userId,
        articleId,
        kind,
        text,
        createdAt,
        embedding,
      });
    return {
      ownerArticle,
      readerArticle,
      ownerMark: await mark(OWNER, ownerArticle, "owner mark", 10),
      readerOld: await mark(readerLibraryId, readerArticle, "reader old", 1),
      readerUnder: await mark(
        readerLibraryId,
        readerArticle,
        "reader underline",
        2,
        "underline",
      ),
      readerNew: await mark(readerLibraryId, readerArticle, "reader new", 3),
    };
  });
  return { ...fx, ...seeded };
}

const first = (numItems = 50) => ({ numItems, cursor: null });

describe("highlights.listMine", () => {
  it("returns only the signed-in reader's marks, newest first", async () => {
    const { reader, owner, readerArticle } = await fixture();
    const result = await reader.query(api.highlights.listMine, {
      paginationOpts: first(),
    });
    expect(result.page.map((m) => m.text)).toEqual([
      "reader new",
      "reader underline",
      "reader old",
    ]);
    expect(result.isDone).toBe(true);
    expect(result.page[1]).toEqual({
      _id: expect.any(String),
      articleId: readerArticle,
      kind: "underline",
      text: "reader underline",
      createdAt: 2,
    });
    const ownerResult = await owner.query(api.highlights.listMine, {
      paginationOpts: first(),
    });
    expect(ownerResult.page.map((m) => m.text)).toEqual(["owner mark"]);
  });

  it("never returns the embedding, even for a large page", async () => {
    const { t, reader, readerLibraryId, readerArticle } = await fixture();
    const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.5);
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i++)
        await ctx.db.insert("highlights", {
          userId: readerLibraryId,
          articleId: readerArticle,
          kind: "highlight",
          text: `bulk ${i}`,
          createdAt: 100 + i,
          embedding,
        });
    });
    const result = await reader.query(api.highlights.listMine, {
      paginationOpts: first(50),
    });
    expect(result.page).toHaveLength(50);
    for (const row of result.page) {
      expect(Object.keys(row).sort()).toEqual(
        ["_id", "articleId", "createdAt", "kind", "text"].sort(),
      );
    }
    // 50 vectors of 1536 numbers would be over 500 KB; the projection is a few KB
    expect(JSON.stringify(result).length).toBeLessThan(20_000);
  });

  it("pages through every mark once, with no repeats or gaps", async () => {
    const { reader, readerLibraryId, readerArticle, t } = await fixture();
    await t.run(async (ctx) => {
      for (let i = 0; i < 7; i++)
        await ctx.db.insert("highlights", {
          userId: readerLibraryId,
          articleId: readerArticle,
          kind: "highlight",
          text: `bulk ${i}`,
          createdAt: 100 + i,
        });
    });
    const seen: string[] = [];
    let page = await reader.query(api.highlights.listMine, {
      paginationOpts: { numItems: 2, cursor: null },
    });
    seen.push(...page.page.map((m) => m.text));
    while (!page.isDone) {
      page = await reader.query(api.highlights.listMine, {
        paginationOpts: { numItems: 2, cursor: page.continueCursor },
      });
      seen.push(...page.page.map((m) => m.text));
    }
    expect(seen).toHaveLength(10);
    expect(new Set(seen).size).toBe(10);
  });
});

describe("mark colours", () => {
  it("keeps the colour a mark was made in, and lists it", async () => {
    const { reader, readerArticle } = await fixture();
    const id = await reader.mutation(api.highlights.create, {
      articleId: readerArticle,
      kind: "highlight",
      color: "pink",
      text: "a pink passage",
    });
    const rows = await reader.query(api.highlights.listByArticle, {
      articleId: readerArticle,
    });
    expect(rows.find((r) => r._id === id)?.color).toBe("pink");
    const mine = await reader.query(api.highlights.listMine, {
      paginationOpts: first(),
    });
    expect(mine.page.find((r) => r._id === id)?.color).toBe("pink");
  });

  it("leaves a mark without a colour when none is given, so it follows the setting", async () => {
    const { reader, readerArticle } = await fixture();
    const id = await reader.mutation(api.highlights.create, {
      articleId: readerArticle,
      kind: "underline",
      text: "an old-style mark",
    });
    const rows = await reader.query(api.highlights.listByArticle, {
      articleId: readerArticle,
    });
    expect(rows.find((r) => r._id === id)?.color).toBeUndefined();
  });

  it("refuses a mark on an article that is not the reader's with a code", async () => {
    const { reader, ownerArticle } = await fixture();
    await expect(
      reader.mutation(api.highlights.create, {
        articleId: ownerArticle,
        kind: "highlight",
        text: "x",
      }),
    ).rejects.toMatchObject({ data: { code: ARTICLE_NOT_FOUND } });
  });

  it("refuses a pen colour on a highlight and the reverse", async () => {
    const { reader, readerArticle, readerOld, readerUnder } = await fixture();
    await expect(
      reader.mutation(api.highlights.create, {
        articleId: readerArticle,
        kind: "highlight",
        color: "cobalt",
        text: "x",
      }),
    ).rejects.toThrow("not for this kind");
    await expect(
      reader.mutation(api.highlights.setColor, {
        highlightId: readerOld,
        color: "forest",
      }),
    ).rejects.toThrow("not for this kind");
    await expect(
      reader.mutation(api.highlights.setColor, {
        highlightId: readerUnder,
        color: "yellow",
      }),
    ).rejects.toThrow("not for this kind");
  });

  it("recolours a mark, and only for its own reader", async () => {
    const { reader, owner, t, readerOld, ownerMark } = await fixture();
    await reader.mutation(api.highlights.setColor, {
      highlightId: readerOld,
      color: "blue",
    });
    expect((await t.run((ctx) => ctx.db.get(readerOld)))?.color).toBe("blue");

    await expect(
      reader.mutation(api.highlights.setColor, {
        highlightId: ownerMark,
        color: "green",
      }),
    ).rejects.toMatchObject({ data: { code: HIGHLIGHT_NOT_FOUND } });
    expect(
      (await t.run((ctx) => ctx.db.get(ownerMark)))?.color,
    ).toBeUndefined();

    await expect(
      owner.mutation(api.highlights.setColor, {
        highlightId: readerOld,
        color: "green",
      }),
    ).rejects.toMatchObject({ data: { code: HIGHLIGHT_NOT_FOUND } });
  });
});

describe("changing a tool's default colour", () => {
  it("first gives colour-less marks the colour they show, and leaves coloured ones alone", async () => {
    const t = await ownerTest(modules);
    const ids = await t.run(async (ctx) => {
      const articleId = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "stamp",
        url: "https://example.com/stamp",
        title: "Stamp",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: Date.now(),
      });
      const mark = (
        kind: "highlight" | "underline",
        color?: "pink" | "cobalt",
      ) =>
        ctx.db.insert("highlights", {
          userId: "default_user",
          articleId,
          kind,
          color,
          text: "a passage",
          createdAt: Date.now(),
        });
      return {
        old: await mark("highlight"),
        pink: await mark("highlight", "pink"),
        underline: await mark("underline"),
      };
    });
    await t.mutation(api.highlights.stampUncoloured, {
      kind: "highlight",
      color: "yellow",
    });
    const colours = await t.run(async (ctx) => ({
      old: (await ctx.db.get("highlights", ids.old))?.color,
      pink: (await ctx.db.get("highlights", ids.pink))?.color,
      underline: (await ctx.db.get("highlights", ids.underline))?.color ?? null,
    }));
    expect(colours).toEqual({ old: "yellow", pink: "pink", underline: null });
  });

  it("refuses a pen colour for highlights", async () => {
    const t = await ownerTest(modules);
    await expect(
      t.mutation(api.highlights.stampUncoloured, {
        kind: "highlight",
        color: "cobalt",
      }),
    ).rejects.toThrow();
  });
});

it("retries the selected occurrence once and keeps adjacent identical quotes distinct", async () => {
  const { reader, readerArticle } = await fixture();
  const args = {
    articleId: readerArticle,
    kind: "highlight" as const,
    text: "tea",
    paragraphIndex: 0,
    occurrence: 1,
    clientKey: "second",
  };
  const id = await reader.mutation(api.highlights.create, args);
  await reader.mutation(api.highlights.setColor, {
    highlightId: id,
    color: "blue",
  });
  expect(await reader.mutation(api.highlights.create, args)).toBe(id);
  await expect(
    reader.mutation(api.highlights.create, { ...args, occurrence: 0 }),
  ).rejects.toThrow("different passage");
  await expect(
    reader.mutation(api.highlights.create, { ...args, occurrence: -1 }),
  ).rejects.toThrow("Invalid mark occurrence");
  await reader.mutation(api.highlights.create, {
    ...args,
    occurrence: 0,
    clientKey: "first",
  });
  const page = await reader.query(api.highlights.listPresentationByArticle, {
    articleId: readerArticle,
    paginationOpts: first(),
  });
  const matches = page.page.filter((r) => r.text === "tea");
  expect(matches.map((r) => r.occurrence).sort()).toEqual([0, 1]);
  expect(matches.find((r) => r._id === id)?.color).toBe("blue");
  const rows = await reader.query(api.highlights.listByArticle, {
    articleId: readerArticle,
  });
  expect(rows.find((r) => r._id === id)?.clientKey).toBe("second");
});
