/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addReader, ownerTest, secondReaderTest } from "../test/owner";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { nodeKey } from "./lib/ideaGraph";
import { metadataTriggers } from "./lib/metadataTriggers";
import { updateQueueStats } from "./readingQueue";

vi.mock("./lib/router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/router")>()),
  embedForLibrary: vi.fn().mockResolvedValue(null),
}));

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const URL_UNDER_TEST = "https://example.com/post";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const written = (userId: string, articleId: Id<"articles">) => ({
  userId,
  articleId,
  createdAt: 1,
});

async function markedArticle(
  ctx: MutationCtx,
  userId = OWNER,
  fields: Partial<{ url: string; guid: string; feedId: Id<"feeds"> }> = {},
) {
  const db = metadataTriggers.wrapDB(ctx).db;
  const articleId = await db.insert("articles", {
    userId,
    guid: URL_UNDER_TEST,
    url: URL_UNDER_TEST,
    title: "A post",
    content: "Some words.",
    contentHtml: "<p>Some words.</p>",
    extractionStatus: "extracted",
    annotationStatus: "annotated",
    estimatedReadMinutes: 4,
    createdAt: 1,
    ...fields,
  });
  const article = await db.get(articleId);
  if (article) await updateQueueStats({ ...ctx, db }, null, article);
  const base = written(userId, articleId);
  const highlightId = await db.insert("highlights", {
    ...base,
    kind: "highlight",
    text: "Some",
  });
  const noteId = await db.insert("userNotes", {
    ...base,
    selectedText: "Some",
    content: "mine",
    contentPlain: "mine",
    updatedAt: 1,
  });
  await db.insert("companionThreads", {
    ...base,
    mode: "ask",
    selection: "Some",
    turns: [{ role: "assistant", content: "An answer" }],
    keptAt: 1,
    updatedAt: 1,
  });
  await db.insert("impressions", {
    ...base,
    rating: 4,
    tags: [],
    updatedAt: 1,
  });
  const reflection = {
    ...base,
    strongestPoint: "a",
    weakestAssumption: "b",
    credibleCounterview: "c",
    questionForYou: "d",
  };
  await db.insert("reflections", { ...reflection, userResponse: "My answer" });
  await db.insert("reflections", reflection);
  await db.insert("savedArticles", { userId, articleId, savedAt: 1 });
  await db.insert("ideaLinks", {
    userId,
    from: nodeKey("note", noteId),
    to: nodeKey("highlight", highlightId),
    createdAt: 1,
  });
  await db.insert("ideaLinks", {
    userId,
    from: nodeKey("article", articleId),
    to: "vault:kept.md",
    createdAt: 1,
  });
  await db.insert("readingActivity", {
    userId,
    articleId,
    day: "2026-12-01",
    visitId: "fixture",
    startedAt: 1,
    updatedAt: 1,
    activeTimeMs: 12_000,
    visibleTimeMs: 12_000,
    timeSpentMs: 12_000,
    maxScrollPercent: 50,
    annotationsOpened: [],
  });
  return articleId;
}

const OWN = [
  "articles",
  "highlights",
  "userNotes",
  "companionThreads",
  "impressions",
  "reflections",
  "savedArticles",
  "ideaLinks",
  "feedArticleCleanup",
] as const;

type Harness = Awaited<ReturnType<typeof ownerTest>>;

const counts = (t: Pick<Harness, "run">, userId = OWNER) =>
  t.run(async (ctx) => {
    const found: Record<string, number> = {};
    for (const table of OWN)
      found[table] = (await ctx.db.query(table).collect()).filter(
        (row) => row.userId === userId,
      ).length;
    return found;
  });
const settle = (t: Pick<Harness, "finishAllScheduledFunctions">) =>
  t.finishAllScheduledFunctions(vi.runAllTimers);
const NOTHING = Object.fromEntries(OWN.map((table) => [table, 0]));

const feed = (t: Pick<Harness, "run">) =>
  t.run((ctx) =>
    ctx.db.insert("feeds", {
      userId: OWNER,
      url: "https://example.com/feed.xml",
      title: "Example",
      isActive: true,
      articleCount: 1,
      createdAt: 1,
    }),
  );
const poll = (
  t: Pick<Harness, "mutation">,
  feedId: Id<"feeds">,
  guid = URL_UNDER_TEST,
  url = URL_UNDER_TEST,
) =>
  t.mutation(internal.articles.upsertFeed, {
    feedId,
    userId: OWNER,
    guid,
    url,
    title: "A post",
    extractionStatus: "failed",
    annotationStatus: "skipped",
    createdAt: 2,
  });
const pasted = (readerDocumentId?: string) => ({
  userId: OWNER,
  guid: URL_UNDER_TEST,
  url: URL_UNDER_TEST,
  title: "A post",
  content: "Some words.",
  contentHtml: "<p>Some words.</p>",
  excerpt: "Some words.",
  wordCount: 2,
  estimatedReadMinutes: 1,
  readerDocumentId,
});

describe("deleting an article", () => {
  it("says what will go, then removes all of it and keeps reading time", async () => {
    const t = await ownerTest(modules);
    const articleId = await t.run((ctx) => markedArticle(ctx));
    const kept = await t.run((ctx) =>
      markedArticle(ctx, OWNER, {
        url: "https://example.com/other",
        guid: "other",
      }),
    );
    expect(await t.query(api.articles.deletionPreview, { articleId })).toEqual({
      highlights: 1,
      userNotes: 1,
      companionThreads: 1,
      impressions: 1,
      reflections: 1,
      partial: false,
      fromFeed: false,
      inReader: false,
      shared: false,
    });
    await t.mutation(api.articles.remove, { articleId });
    expect(await t.query(api.articles.getById, { articleId })).toBeNull();
    await settle(t);
    const left = await t.run(async (ctx) => {
      const rows: string[] = [];
      for (const table of [
        "highlights",
        "userNotes",
        "companionThreads",
        "impressions",
        "reflections",
        "savedArticles",
        "readingActivity",
      ] as const)
        for (const row of await ctx.db.query(table).collect())
          if (row.articleId === articleId) rows.push(table);
      return rows;
    });
    expect(left).toEqual(["readingActivity"]);
    expect(await counts(t)).toEqual({
      articles: 1,
      highlights: 1,
      userNotes: 1,
      companionThreads: 1,
      impressions: 1,
      reflections: 2,
      savedArticles: 1,
      ideaLinks: 2,
      feedArticleCleanup: 0,
    });
    expect(await t.query(api.articles.getById, { articleId: kept })).not.toBe(
      null,
    );
    expect(
      await t.run((ctx) => ctx.db.query("readingQueueStats").unique()),
    ).toMatchObject({ waiting: 1, annotated: 1 });
  });

  it("refuses another reader and a signed-out caller, and changes nothing", async () => {
    const { t, owner, reader, readerLibraryId } =
      await secondReaderTest(modules);
    const articleId = await t.run((ctx) => markedArticle(ctx));
    await t.run((ctx) => markedArticle(ctx, readerLibraryId));
    const before = await counts(t);
    expect(
      await reader.query(api.articles.deletionPreview, { articleId }),
    ).toBeNull();
    await expect(
      reader.mutation(api.articles.remove, { articleId }),
    ).rejects.toThrow("Article not found");
    await expect(
      t.mutation(api.articles.remove, { articleId }),
    ).rejects.toThrow("Sign in");
    await settle(t);
    expect(await counts(t)).toEqual(before);

    await owner.mutation(api.articles.remove, { articleId });
    await settle(t);
    expect(await counts(t)).toEqual(NOTHING);
    expect(await counts(t, readerLibraryId)).toEqual({
      ...before,
    });
  });

  it("refuses a disabled reader", async () => {
    const t = await ownerTest(modules);
    const { client } = await addReader(
      t as unknown as Parameters<typeof addReader>[0],
      { email: "off@example.com", status: "disabled" },
    );
    const articleId = await t.run((ctx) => markedArticle(ctx));
    await expect(
      client.mutation(api.articles.remove, { articleId }),
    ).rejects.toThrow("Sign in");
  });

  it("removes a book with its parts, index and marks", async () => {
    const t = await ownerTest(modules);
    const articleId = await t.run(async (ctx) => {
      const db = metadataTriggers.wrapDB(ctx).db;
      const id = await markedArticle(ctx, OWNER, {
        guid: "pdf:book",
        url: "pdf:book",
      });
      await db.patch(id, {
        bookUnitCount: 9,
        bookOutline: Array.from({ length: 9 }, (_, index) => ({
          title: `Part ${index}`,
          minutes: 1,
        })),
      });
      const own = { userId: OWNER, articleId: id };
      await db.insert("books", {
        ...own,
        unitCount: 9,
        finishedThrough: -1,
        furthestUnit: -1,
        furthestScroll: 0,
        finished: false,
        createdAt: 1,
      });
      for (let index = 0; index < 9; index++) {
        const unitId = await db.insert("bookUnits", {
          ...own,
          index,
          title: `Part ${index}`,
          content: "Words",
          contentHtml: "<p>Words</p>",
          wordCount: 1,
          estimatedReadMinutes: 1,
          annotationStatus: "deferred",
        });
        await db.insert("bookUnitStatus", {
          ...own,
          index,
          unitId,
          annotationStatus: "deferred",
        });
        await db.insert("bookIndexUnits", {
          ...own,
          stage: "summary",
          unitIndex: index,
          status: "done",
          claimedAt: 1,
          attempts: 1,
          summary: "Short",
        });
        await db.insert("bookPassages", {
          ...own,
          unitIndex: index,
          passageIndex: 0,
          heading: "Part",
          text: "Words",
          embedding: Array(1536).fill(0),
        });
      }
      return id;
    });
    await t.mutation(api.articles.remove, { articleId });
    expect(await t.run((ctx) => ctx.db.query("books").first())).toBeNull();
    await settle(t);
    expect(await counts(t)).toEqual(NOTHING);
    for (const table of [
      "bookUnits",
      "bookUnitStatus",
      "bookPartCards",
      "bookIndexUnits",
      "bookPassages",
      "articleMetadata",
      "offlineRevisions",
    ] as const)
      expect(
        await t.run((ctx) => ctx.db.query(table).first()),
        table,
      ).toBeNull();
  });

  it("keeps a deleted post out of later feed checks until the reader adds it", async () => {
    const t = await ownerTest(modules);
    const feedId = await feed(t);
    const first = await poll(t, feedId, "post-1");
    if (!first) throw new Error("The post did not arrive");
    await t.mutation(api.articles.remove, { articleId: first.articleId });
    await settle(t);
    expect(await poll(t, feedId, "post-1")).toBeNull();
    expect(
      await poll(t, feedId, "post-1", "https://example.com/moved"),
    ).toBeNull();
    expect(
      await poll(t, feedId, "post-2", "https://example.com/second"),
    ).toMatchObject({ created: true });

    const again = await t.mutation(internal.articles.insertExtracted, pasted());
    expect(again).not.toBeNull();
    expect(await poll(t, feedId, "post-1")).toEqual({
      articleId: again,
      created: false,
    });
  });

  it("keeps every address an article was known by out of later checks", async () => {
    const t = await ownerTest(modules);
    const feedId = await feed(t);
    const articleId = await t.mutation(
      internal.articles.insertExtracted,
      pasted(),
    );
    if (!articleId) throw new Error("The article was not saved");
    await poll(t, feedId, "feed-guid");
    await t.mutation(api.articles.remove, { articleId });
    expect(
      await poll(t, feedId, "feed-guid", "https://example.com/new-address"),
    ).toBeNull();
  });

  it("keeps the article out while a long list of addresses is still being retired", async () => {
    const t = await ownerTest(modules);
    const feedId = await feed(t);
    const articleId = await t.mutation(
      internal.articles.insertExtracted,
      pasted(),
    );
    await t.run(async (ctx) => {
      for (let n = 0; n < 120; n++)
        await ctx.db.insert("articleImportKeys", {
          userId: OWNER,
          key: `receipt-${n}`,
          articleId,
        });
    });
    await poll(t, feedId, "late-guid");
    await t.mutation(api.articles.remove, { articleId });
    const moved = "https://example.com/moved";
    const pending = await t.run(async (ctx) =>
      (await ctx.db.query("articleImportKeys").collect()).filter(
        (row) => row.articleId,
      ),
    );
    expect(pending.length).toBeGreaterThan(0);
    expect(await poll(t, feedId, "late-guid", moved)).toBeNull();
    await settle(t);
    expect(await poll(t, feedId, "late-guid", moved)).toBeNull();
    expect(
      (
        await t.run((ctx) => ctx.db.query("articleImportKeys").collect())
      ).filter((row) => row.articleId),
    ).toEqual([]);
  });

  it("leaves Readwise Reader alone and does not import the document again", async () => {
    vi.stubEnv("READWISE_TOKEN", "isolated-test-token");
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        requests.push(init?.method ?? "GET");
        return Response.json({
          results: new URL(input).searchParams.get("location")
            ? [
                {
                  id: "reader-1",
                  url: URL_UNDER_TEST,
                  category: "article",
                  parent_id: null,
                  title: "From Reader",
                  html_content: "<p>Text from Reader.</p>",
                },
              ]
            : [],
          nextPageCursor: null,
        });
      }),
    );
    const t = await ownerTest(modules);
    const sync = () =>
      t.action(internal.actions.readwiseSync.sync, { userId: OWNER });
    await sync();
    const article = await t.run((ctx) => ctx.db.query("articles").unique());
    if (!article) throw new Error("Reader did not import");
    expect(article.readerDocumentId).toBe("reader-1");
    expect(
      await t.query(api.articles.deletionPreview, { articleId: article._id }),
    ).toMatchObject({ inReader: true });
    await t.mutation(api.articles.remove, { articleId: article._id });
    await settle(t);
    await t.run(async (ctx) => {
      const state = await ctx.db.query("readwiseSyncState").unique();
      if (state) await ctx.db.delete(state._id);
    });
    await sync();
    expect(await t.run((ctx) => ctx.db.query("articles").first())).toBeNull();
    expect(new Set(requests)).toEqual(new Set(["GET"]));
  });

  it("lets a feed removal that is checking the same article carry on", async () => {
    const t = await ownerTest(modules);
    const feedId = await feed(t);
    const articleId = await t.run((ctx) =>
      markedArticle(ctx, OWNER, { feedId }),
    );
    await t.mutation(internal.feeds.removeArticles, {
      userId: OWNER,
      feedId,
      choice: "all",
    });
    await t.mutation(api.articles.remove, { articleId });
    await settle(t);
    expect(await counts(t)).toEqual(NOTHING);
  });

  it("clears the ready card of a deleted import", async () => {
    const t = await ownerTest(modules);
    const articleId = await t.run(async (ctx) => {
      const id = await markedArticle(ctx);
      await ctx.db.insert("documentImports", {
        userId: OWNER,
        storageId: await ctx.storage.store(new Blob(["x"])),
        fileName: "post.pdf",
        status: "ready",
        step: "text",
        articleId: id,
        createdAt: 1,
        updatedAt: 1,
      });
      return id;
    });
    expect(await t.query(api.documentImports.latest, {})).not.toBeNull();
    await t.mutation(api.articles.remove, { articleId });
    expect(await t.query(api.documentImports.latest, {})).toBeNull();
  });
});
