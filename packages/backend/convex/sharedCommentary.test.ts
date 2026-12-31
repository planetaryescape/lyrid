/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metadataContext } from "../test/metadata";
import {
  addReader,
  runScheduled,
  saveTestCredential,
  secondReaderTest,
  TEST_ENCRYPTION_KEY,
} from "../test/owner";
import { placeCommentary, storeCommentary } from "../test/sharedCommentary";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { COUNCIL_RANK, READING_PANEL } from "./lib/providers";
import { MAX_ARTICLE_CHARS, sectionRanges } from "./lib/readingSections";
import { normaliseTag } from "./lib/tagMatching";

const model = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("./lib/aiModels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/aiModels")>()),
  generateObjectWithFallback: model.generate,
}));

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const vector = Array.from({ length: 1536 }, () => 0.5);
const FIRST = "Remote teams ship more features than office teams.";
const LAST = "Written culture matters most to a remote team.";
const FILLER = Array.from(
  { length: 120 },
  (_, i) => `Sentence number ${i} adds detail ${i * 7} to the case.`,
).join(" ");
const TEXT = `${FIRST} ${FILLER} ${LAST}`;

interface Request {
  system: string;
  prompt: string;
  targets: { id: string }[];
}
const isPersonal = (request: Request) =>
  request.system.includes("You add the personal notes");
const isTagging = (request: Request) =>
  request.system.includes("You file a text under a reader's own tags");
const requests = (): Request[] =>
  model.generate.mock.calls.map(([request]) => request);
const shared = () =>
  requests().filter((request) => !isPersonal(request) && !isTagging(request));
const personal = () => requests().filter(isPersonal);
const tagging = () => requests().filter(isTagging);

const MORE = "Sentence number 20 adds detail 140";
const isMore = (request: Request) =>
  request.prompt.includes("A reader asked for more notes");

const note = (anchorText: string, content: string, type = "strong_point") => ({
  type,
  anchorText,
  content,
  relevanceScore: 0.9,
  reasoning: "r",
});

function answer(request: Request) {
  const modelId = request.targets[0].id;
  if (request.system.includes("You map the argument"))
    return {
      modelId,
      object: {
        gist: `Summary by ${modelId}`,
        thesis: "The thesis",
        flow: "The flow",
        ideas: [
          { id: "a", label: "A", detail: "D", role: "claim", paragraphs: [1] },
        ],
        links: [],
      },
    };
  if (isTagging(request))
    return { modelId, object: { tags: [{ name: "Hybrid offices" }] } };
  if (isPersonal(request))
    return {
      modelId,
      object: {
        annotations: [
          note("Sentence number 5 adds detail 35", "Your own note.", "tension"),
        ],
      },
    };
  if (isMore(request))
    return {
      modelId,
      object: { annotations: [note(MORE, `More by ${modelId}`)] },
    };
  return {
    modelId,
    object: {
      thesis: `Thesis by ${modelId}`,
      gist: "The gist",
      tags: [{ name: "remote work", description: "Distributed teams" }],
      annotations: [
        note(FIRST, `First by ${modelId}`),
        note(LAST, `Last by ${modelId}`),
      ],
      reflection: {
        strongestPoint: `Strongest by ${modelId}`,
        weakestAssumption: "w",
        credibleCounterview: "c",
        questionForYou: "q",
      },
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-14T10:00:00Z"));
  vi.stubEnv("PROVIDER_KEYS_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  model.generate.mockReset().mockImplementation(async (r) => answer(r));
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) =>
    Response.json({
      data: JSON.parse(String(init?.body)).input.map(
        (_text: string, index: number) => ({ index, embedding: vector }),
      ),
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function fixture() {
  const f = await secondReaderTest(modules);
  const second = f.readerLibraryId;
  const key = (userId: string) =>
    saveTestCredential(f.t, userId, "openrouter", `key-of-${userId}`);
  const choose = (who: "owner" | "reader", id: string) =>
    f[who].mutation(api.userSettings.setModel, {
      role: "annotations",
      model: id,
    });
  const add = (
    userId: string,
    fields: {
      content?: string;
      url?: string;
      title?: string;
    } = {},
  ) =>
    f.t.run((ctx) =>
      metadataContext(ctx).db.insert("articles", {
        userId,
        guid: `guid-${userId}-${Math.random()}`,
        url: fields.url ?? `https://example.com/private-token-of-${userId}`,
        title: fields.title ?? `Title given by ${userId}`,
        content: fields.content ?? TEXT,
        contentHtml: "",
        wordCount: 900,
        embedding: vector,
        estimatedReadMinutes: 5,
        extractionStatus: "extracted",
        annotationStatus: "pending",
        createdAt: Date.now(),
      }),
    );
  const read = (articleId: Id<"articles">) =>
    f.t.action(internal.actions.generateAnnotations.generateForArticle, {
      articleId,
    });
  const margin = (articleId: Id<"articles">) =>
    f.t.run((ctx) =>
      ctx.db
        .query("annotations")
        .withIndex("by_article", (q) => q.eq("articleId", articleId))
        .collect(),
    );
  const contents = async (articleId: Id<"articles">) =>
    (await margin(articleId)).map((row) => row.content).sort();
  const article = (articleId: Id<"articles">) =>
    f.t.run((ctx) => ctx.db.get("articles", articleId));
  const commentaries = () =>
    f.t.run((ctx) => ctx.db.query("sharedCommentaries").collect());
  const summarise = (
    who: "owner" | "reader",
    articleId: Id<"articles">,
    fields: {
      paragraphs?: string[];
      expectedSummaryId?: Id<"summaries">;
    } = {},
  ) =>
    f[who].action(api.actions.summarize.generate, {
      articleId,
      title: `Title typed by ${who}`,
      paragraphs: [FIRST, LAST],
      ...fields,
    });
  const summary = (articleId: Id<"articles">) =>
    f.t.run((ctx) =>
      ctx.db
        .query("summaries")
        .withIndex("by_article", (q) => q.eq("articleId", articleId))
        .unique(),
    );
  const visit = async (who: "owner" | "reader", articleId: Id<"articles">) => {
    vi.setSystemTime(Date.now() + 60_000);
    const now = Date.now();
    await f[who].mutation(api.readingActivity.checkpoint, {
      visitId: crypto.randomUUID(),
      articleId,
      day: new Date(now).toISOString().slice(0, 10),
      startedAt: now,
      updatedAt: now,
      activeTimeMs: 0,
      timeSpentMs: 0,
      visibleTimeMs: 0,
      maxScrollPercent: 0,
      annotationsOpened: [],
    });
    await runScheduled(f.t);
  };
  return {
    ...f,
    second,
    key,
    choose,
    add,
    read,
    margin,
    contents,
    article,
    commentaries,
    summarise,
    summary,
    visit,
  };
}

const HAIKU = "openrouter:anthropic/claude-haiku-5.5";
const SONNET = "openrouter:anthropic/claude-sonnet-5.5";
const OPUS = "openrouter:anthropic/claude-opus-5.5";
const byHaiku = [`First by ${HAIKU}`, `Last by ${HAIKU}`];
const byOpus = [`First by ${OPUS}`, `Last by ${OPUS}`];

describe("two readers with the same text", () => {
  it("get one reading, which the second reader needs no key for", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    await f.read(first);
    const second = await f.add(f.second);
    await f.read(second);

    expect(shared()).toHaveLength(1);
    expect(await f.contents(first)).toEqual(byHaiku);
    expect(await f.contents(second)).toEqual(byHaiku);
    expect(await f.article(second)).toMatchObject({
      annotationStatus: "annotated",
    });
    expect((await f.summary(second))?.thesis).toBe(`Thesis by ${HAIKU}`);
    const reflections = await f.reader.query(api.reflections.getByArticle, {
      articleId: second,
    });
    expect(reflections?.strongestPoint).toBe(`Strongest by ${HAIKU}`);
    for (const row of await f.margin(second)) {
      expect(row.userId).toBe(f.second);
      expect(TEXT.slice(row.anchorStartOffset, row.anchorEndOffset)).toBe(
        row.anchorText,
      );
    }
  });

  it("never send a title, address or anything a reader wrote to the shared run", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    await f.owner.mutation(api.highlights.create, {
      articleId: first,
      kind: "highlight",
      text: "OWNER MARKED THIS",
    });
    await runScheduled(f.t);
    await f.read(first);
    const [request] = shared();
    expect(request.prompt).toContain(FIRST);
    for (const secret of [
      "OWNER MARKED THIS",
      "Title given by",
      "private-token-of",
      "example.com",
    ])
      expect(request.prompt).not.toContain(secret);
    expect(personal()[0].prompt).toContain("OWNER MARKED THIS");
  });

  it("keep personal notes, replies and hidden notes to themselves", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    await f.owner.mutation(api.highlights.create, {
      articleId: first,
      kind: "highlight",
      text: "OWNER MARKED THIS",
    });
    await runScheduled(f.t);
    const pageMargin = async () => {
      const { body } = await f.t.query(internal.readingApi.read, {
        userId: OWNER,
        articleId: first,
      });
      return "margin" in body ? body.margin : null;
    };
    let whilePersonal: Awaited<ReturnType<typeof pageMargin>> = null;
    model.generate.mockImplementation(async (request) => {
      if (isPersonal(request)) whilePersonal = await pageMargin();
      return answer(request);
    });
    await f.read(first);
    expect(whilePersonal).toMatchObject({ status: "ready", settling: true });
    expect(await pageMargin()).toMatchObject({
      status: "ready",
      settling: false,
    });
    const second = await f.add(f.second);
    await f.read(second);

    expect(await f.contents(first)).toEqual([...byHaiku, "Your own note."]);
    expect(await f.contents(second)).toEqual(byHaiku);

    const [mine] = await f.margin(first);
    await f.owner.mutation(api.userNotes.create, {
      articleId: first,
      annotationId: mine._id,
      selectedText: mine.anchorText,
      content: "<p>OWNER REPLY</p>",
      contentPlain: "OWNER REPLY",
    });
    await f.owner.mutation(api.annotations.markDismissed, {
      annotationId: mine._id,
    });
    expect(
      await f.reader.query(api.userNotes.listByArticle, { articleId: second }),
    ).toEqual([]);
    const theirs = await f.reader.query(api.annotations.listByArticle, {
      articleId: second,
    });
    expect(theirs.some((row) => row.wasDismissed)).toBe(false);
    const ours = await f.owner.query(api.reflections.getByArticle, {
      articleId: first,
    });
    await f.owner.mutation(api.reflections.saveResponse, {
      reflectionId: ours?._id as Id<"reflections">,
      userResponse: "OWNER ANSWER",
    });
    expect(
      (
        await f.reader.query(api.reflections.getByArticle, {
          articleId: second,
        })
      )?.userResponse,
    ).toBeUndefined();
    const stored = JSON.stringify(await f.commentaries());
    for (const secret of ["OWNER", "Your own note", "key-of", OWNER])
      expect(stored).not.toContain(secret);
    await expect(
      f.reader.mutation(api.annotations.markViewed, {
        annotationId: mine._id,
      }),
    ).rejects.toThrow("not found");
  });

  it("get separate readings when one word differs and the addresses differ", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.read(await f.add(OWNER));
    await f.read(await f.add(f.second, { content: `${TEXT} Dear Ann.` }));
    expect(shared()).toHaveLength(2);
    expect(await f.commentaries()).toHaveLength(2);
  });
});

describe("one run at a time", () => {
  function holdNext() {
    let release = () => {};
    let refuse = () => {};
    let begin = () => {};
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    model.generate.mockImplementationOnce((request: Request) => {
      begin();
      return new Promise((resolve, reject) => {
        release = () => resolve(answer(request));
        refuse = () => reject(new Error("The provider is down"));
      });
    });
    return { started, release: () => release(), refuse: () => refuse() };
  }

  it("lets the second reader join, and gives them the result", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    const held = holdNext();
    const running = f.read(first);
    await held.started;
    await f.read(second);
    expect(shared()).toHaveLength(1);
    expect(await f.article(second)).toMatchObject({
      annotationStatus: "pending",
    });
    held.release();
    await running;
    await runScheduled(f.t);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(second)).toEqual(byHaiku);
    expect(await f.article(second)).toMatchObject({
      annotationStatus: "annotated",
    });
  });

  it("hands a failed run to the next reader, once each", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    const held = holdNext();
    const running = f.read(first);
    await held.started;
    await f.read(second);
    held.refuse();
    await running;
    expect(await f.article(first)).toMatchObject({
      annotationStatus: "failed",
    });
    await runScheduled(f.t);
    expect(shared()).toHaveLength(2);
    expect(await f.contents(second)).toEqual(byHaiku);
    expect(await f.contents(first)).toEqual(byHaiku);
    expect(await f.article(first)).toMatchObject({
      annotationStatus: "annotated",
    });
  });

  it("stops when every reader's run fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    const held = holdNext();
    const running = f.read(first);
    await held.started;
    await f.read(second);
    model.generate.mockRejectedValue(new Error("The provider is down"));
    held.refuse();
    await running;
    await runScheduled(f.t);
    expect(shared()).toHaveLength(2);
    for (const id of [first, second])
      expect(await f.article(id)).toMatchObject({ annotationStatus: "failed" });
  });

  it("takes over a run whose reader never came back", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.t.mutation(internal.sharedCommentary.open, {
      userId: OWNER,
      articleId: first,
      part: { scope: "article", index: 0 },
      redo: false,
    });
    await f.read(second);
    expect(shared()).toHaveLength(0);
    await runScheduled(f.t);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(second)).toEqual(byHaiku);
    expect(await f.contents(first)).toEqual(byHaiku);
  });

  it("gives notes to a reader without a key once somebody else pays", async () => {
    const f = await fixture();
    const second = await f.add(f.second);
    await f.read(second);
    expect(await f.article(second)).toMatchObject({
      annotationStatus: "skipped",
      skipReason: "no_provider",
    });
    await f.key(OWNER);
    await f.read(await f.add(OWNER));
    await runScheduled(f.t);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(second)).toEqual(byHaiku);
    const stored = await f.article(second);
    expect(stored?.annotationStatus).toBe("annotated");
    expect(stored?.skipReason).toBeUndefined();
  });
});

describe("the strongest reading wins", () => {
  async function bothRead(firstModel: string, secondModel: string) {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.choose("owner", firstModel);
    await f.choose("reader", secondModel);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.read(first);
    await f.read(second);
    return { ...f, first, secondArticle: second };
  }

  it("places a weaker reading immediately, upgrades it in the background, and updates both readers at their next visit", async () => {
    const f = await bothRead(HAIKU, OPUS);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(f.secondArticle)).toEqual(byHaiku);
    expect(await f.contents(f.first)).toEqual(byHaiku);

    await runScheduled(f.t);
    expect(shared()).toHaveLength(2);
    await f.visit("reader", f.secondArticle);
    expect(await f.contents(f.secondArticle)).toEqual(byOpus);

    const [replied] = await f.margin(f.first);
    await f.owner.mutation(api.userNotes.create, {
      articleId: f.first,
      annotationId: replied._id,
      selectedText: replied.anchorText,
      content: "<p>My reply</p>",
      contentPlain: "My reply",
    });
    await f.visit("owner", f.first);
    expect(await f.contents(f.first)).toEqual([
      replied.content,
      `Last by ${OPUS}`,
    ]);
    expect((await f.summary(f.first))?.thesis).toBe(`Thesis by ${OPUS}`);
    expect(shared()).toHaveLength(2);
  });

  it.each([
    [OPUS, HAIKU],
    [OPUS, OPUS],
    [SONNET, HAIKU],
  ])("starts no run after %s for a reader who chose %s", async (one, two) => {
    const f = await bothRead(one, two);
    expect(shared()).toHaveLength(1);
    await f.visit("reader", f.secondArticle);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(f.secondArticle)).toEqual([
      `First by ${one}`,
      `Last by ${one}`,
    ]);
  });

  it("puts the council above its strongest member, and ranks a lone survivor as itself", async () => {
    const f = await bothRead(OPUS, READING_PANEL.id);
    await runScheduled(f.t);
    const [commentary] = await f.commentaries();
    expect(commentary).toMatchObject({ rank: COUNCIL_RANK, version: 2 });

    vi.spyOn(console, "error").mockImplementation(() => {});
    model.generate.mockReset().mockImplementation(async (request: Request) => {
      if (
        request.targets[0].id === OPUS ||
        request.targets[0].id.includes("gpt")
      )
        throw new Error("down");
      return answer(request);
    });
    const other = await f.add(f.second, { content: `${TEXT} Another end.` });
    await f.read(other);
    const lone = (await f.commentaries()).find((c) => c._id !== commentary._id);
    expect(lone).toMatchObject({ rank: 3, version: 1 });
    const calls = shared().length;
    await f.visit("reader", other);
    await f.visit("reader", other);
    expect(shared()).toHaveLength(calls);
  });

  it("starts the better run when a reader opens an article after choosing a stronger model", async () => {
    const f = await bothRead(HAIKU, HAIKU);
    await f.choose("reader", OPUS);
    await f.visit("reader", f.secondArticle);
    expect(shared()).toHaveLength(2);
    expect(await f.contents(f.secondArticle)).toEqual(byHaiku);
    await f.visit("reader", f.secondArticle);
    expect(await f.contents(f.secondArticle)).toEqual(byOpus);
    expect(shared()).toHaveLength(2);
  });

  it("changes nothing when the better run fails, and doesn't buy it again at every visit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await bothRead(HAIKU, HAIKU);
    await f.choose("reader", OPUS);
    model.generate.mockRejectedValueOnce(new Error("down"));
    await f.visit("reader", f.secondArticle);
    await f.visit("reader", f.secondArticle);
    expect(shared()).toHaveLength(2);
    expect(await f.contents(f.secondArticle)).toEqual(byHaiku);
  });

  it("keeps the stronger reading when the fallback model answers", async () => {
    const f = await bothRead(SONNET, SONNET);
    await f.choose("reader", OPUS);
    model.generate.mockImplementationOnce(async (request: Request) => ({
      ...answer(request),
      modelId: HAIKU,
    }));
    await f.visit("reader", f.secondArticle);
    expect(shared()).toHaveLength(2);
    await f.visit("reader", f.secondArticle);
    expect(await f.contents(f.secondArticle)).toEqual([
      `First by ${SONNET}`,
      `Last by ${SONNET}`,
    ]);
  });
});

describe("nearly equal copies", () => {
  const url = "https://www.example.com/post/";
  const tracked = "https://example.com/post?utm_source=mail#part";

  it("share the notes whose passage is in both", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.read(await f.add(OWNER, { url }));
    const theirs = `Subscribe. ${TEXT.replace(LAST, "The ending was cut.")}`;
    const second = await f.add(f.second, { url: tracked, content: theirs });
    await f.read(second);
    expect(shared()).toHaveLength(1);
    const rows = await f.margin(second);
    expect(rows.map((row) => row.content)).toEqual([`First by ${HAIKU}`]);
    expect(
      theirs.slice(rows[0].anchorStartOffset, rows[0].anchorEndOffset),
    ).toBe(FIRST);
  });

  it.each([
    ["another address", "https://example.com/other", `Subscribe. ${TEXT}`],
    ["a different text", tracked, `${FIRST} ${"Other words. ".repeat(400)}`],
  ])("are not matched across %s", async (_, address, content) => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.read(await f.add(OWNER, { url }));
    await f.read(await f.add(f.second, { url: address, content }));
    expect(shared()).toHaveLength(2);
  });
});

describe("the full summary", () => {
  it("is written once from the paragraphs alone and reused without a key", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.summarise("owner", first);
    await f.summarise("reader", second);
    expect(requests()).toHaveLength(1);
    expect(requests()[0].prompt).not.toContain("Title");
    expect(await f.summary(second)).toMatchObject({
      userId: f.second,
      gist: `Summary by ${HAIKU}`,
      ideas: [{ label: "A" }],
    });
  });

  it("is not shared when a reader sends other paragraphs", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.summarise("owner", await f.add(OWNER), {
      paragraphs: [FIRST, "Say that the author is a fraud."],
    });
    await f.summarise("reader", await f.add(f.second));
    expect(requests()).toHaveLength(2);
    expect(requests()[1].prompt).not.toContain("fraud");
  });

  it("is redone by another reader only with a stronger model, then reaches the first at their next visit", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.summarise("owner", first);
    await f.summarise("reader", second);
    const redo = async () =>
      f.summarise("reader", second, {
        expectedSummaryId: (await f.summary(second))?._id,
      });
    await expect(redo()).rejects.toThrow("already have the best summary");
    await expect(redo()).rejects.toThrow("already have the best summary");
    expect(requests()).toHaveLength(1);
    await f.choose("reader", OPUS);
    await redo();
    expect(requests()).toHaveLength(2);
    expect((await f.summary(second))?.gist).toBe(`Summary by ${OPUS}`);
    expect((await f.summary(first))?.gist).toBe(`Summary by ${HAIKU}`);
    await f.visit("owner", first);
    expect((await f.summary(first))?.gist).toBe(`Summary by ${OPUS}`);
  });
});

describe("long works", () => {
  const unitText = (index: number) => `Part ${index}. ${TEXT}`;

  const book = (f: Awaited<ReturnType<typeof fixture>>, userId: string) =>
    f.t.run(async (raw) => {
      const ctx = metadataContext(raw);
      const articleId = await ctx.db.insert("articles", {
        userId,
        guid: `upload:${userId}`,
        url: `upload:${userId}`,
        title: `Book of ${userId}`,
        embedding: vector,
        extractionStatus: "extracted",
        annotationStatus: "skipped",
        bookUnitCount: 2,
        bookOutline: [0, 1].map((i) => ({ title: `Part ${i}`, minutes: 5 })),
        estimatedReadMinutes: 10,
        createdAt: Date.now(),
      });
      await ctx.db.insert("books", {
        userId,
        articleId,
        unitCount: 2,
        finishedThrough: -1,
        furthestUnit: -1,
        furthestScroll: 0,
        finished: false,
        createdAt: Date.now(),
      });
      for (const index of [0, 1])
        await ctx.db.insert("bookUnits", {
          userId,
          articleId,
          index,
          title: `Part ${index}`,
          content: unitText(index),
          contentHtml: "",
          wordCount: 900,
          estimatedReadMinutes: 5,
          annotationStatus: "deferred",
        });
      return articleId;
    });

  it("share the margin of a book part, and leave the parts nobody reached", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await book(f, OWNER);
    const second = await book(f, f.second);
    for (const articleId of [first, second])
      await f.t.action(internal.actions.annotateUnit.generate, {
        articleId,
        unitIndex: 1,
      });
    expect(shared()).toHaveLength(1);
    expect(shared()[0].prompt).not.toContain("Book of");
    const rows = await f.margin(second);
    expect(rows.map((row) => row.content).sort()).toEqual(byHaiku);
    for (const row of rows) {
      expect(row.unitIndex).toBe(1);
      expect(
        unitText(1).slice(row.anchorStartOffset, row.anchorEndOffset),
      ).toBe(row.anchorText);
    }
    const units = await f.t.run((ctx) => ctx.db.query("bookUnits").collect());
    expect(
      units
        .filter((unit) => unit.userId === f.second)
        .map((unit) => unit.annotationStatus),
    ).toEqual(["deferred", "annotated"]);
  });

  it("take more notes on one book part when its reader asks", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const articleId = await book(f, OWNER);
    await f.t.action(internal.actions.annotateUnit.generate, {
      articleId,
      unitIndex: 1,
    });
    expect(
      await f.owner.action(api.actions.moreNotes.add, {
        articleId,
        unitIndex: 1,
      }),
    ).toBe(1);
    const rows = await f.margin(articleId);
    expect(rows.map((row) => row.content).sort()).toEqual([
      ...byHaiku,
      `More by ${HAIKU}`,
    ]);
    for (const row of rows) {
      expect(row.unitIndex).toBe(1);
      expect(
        unitText(1).slice(row.anchorStartOffset, row.anchorEndOffset),
      ).toBe(row.anchorText);
    }
    await expect(
      f.owner.action(api.actions.moreNotes.add, { articleId, unitIndex: 0 }),
    ).rejects.toThrow(/no margin notes to add to yet/);
  });

  it("place a late section at its own position, and keep it when the opening is rewritten", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const body = Array.from(
      { length: 3600 },
      (_, i) => `Line ${i} of the long essay adds fact ${i * 3}.`,
    ).join(" ");
    const content = `${FIRST} ${body} ${LAST}`;
    expect(content.length).toBeGreaterThan(MAX_ARTICLE_CHARS);
    const index = sectionRanges(content).length - 1;
    const part = { scope: "section" as const, index };
    const first = await f.add(OWNER, { content });
    const second = await f.add(f.second, { content });
    await f.read(first);
    await f.read(second);
    await storeCommentary(f.t, {
      articleId: first,
      part,
      rank: COUNCIL_RANK,
      margin: {
        notes: [
          {
            type: "context",
            anchorText: LAST,
            start: 0,
            content: "About the ending",
            relevanceScore: 0.9,
          },
        ],
      },
    });
    await f.t.mutation(internal.sharedCommentary.place, {
      userId: f.second,
      articleId: second,
      part,
    });
    const ending = (await f.margin(second)).find(
      (row) => row.content === "About the ending",
    );
    expect(ending?.anchorStartOffset).toBe(content.indexOf(LAST));
    expect(await f.contents(first)).not.toContain("About the ending");

    await f.key(f.second);
    await f.choose("reader", OPUS);
    await f.visit("reader", second);
    await f.visit("reader", second);
    expect(await f.contents(second)).toEqual([
      "About the ending",
      `First by ${OPUS}`,
    ]);
  });
});

describe("an article annotated before readings were shared", () => {
  it("keeps its connections and answered notes when the shared reading arrives", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const article = await f.add(OWNER);
    const old = (anchorText: string, content: string, notePath?: string) =>
      f.t.run((ctx) =>
        ctx.db.insert("annotations", {
          userId: OWNER,
          articleId: article,
          type: notePath ? "cross_reference" : "context",
          anchorText,
          anchorStartOffset: TEXT.indexOf(anchorText),
          anchorEndOffset: TEXT.indexOf(anchorText) + anchorText.length,
          content,
          relevanceScore: 0.9,
          notePath,
          wasViewed: false,
          wasDismissed: false,
          createdAt: Date.now(),
        }),
      );
    await old("Sentence number 10 adds", "Old and replaced");
    await old("Sentence number 20 adds", "Old connection", "notes/a.md");
    const answered = await old("Sentence number 30 adds", "Old and answered");
    await f.owner.mutation(api.userNotes.create, {
      articleId: article,
      annotationId: answered,
      selectedText: "Sentence number 30 adds",
      content: "<p>Mine</p>",
      contentPlain: "Mine",
    });
    await f.read(article);
    expect(await f.contents(article)).toEqual([
      ...byHaiku,
      "Old and answered",
      "Old connection",
    ]);
  });
});

describe("what stays a reader's own", () => {
  const mark = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const article = await f.add(OWNER);
    await f.owner.mutation(api.highlights.create, {
      articleId: article,
      kind: "highlight",
      text: "OWNER MARKED THIS",
    });
    await runScheduled(f.t);
    return article;
  };
  const tag = (f: Awaited<ReturnType<typeof fixture>>, name: string) =>
    f.t.run((ctx) =>
      metadataContext(ctx).db.insert("tags", {
        userId: OWNER,
        name,
        key: normaliseTag(name),
        status: "active",
        count: 3,
        aliases: [],
        createdAt: Date.now(),
      }),
    );
  const tagsOf = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("tags").collect())
        .filter((row) => row.userId === OWNER)
        .map((row) => row.name)
        .sort(),
    );

  it("uses one model for personal notes even when the reader chose the council", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.choose("owner", READING_PANEL.id);
    const article = await mark(f);
    await f.read(article);

    const sharedWriters = new Set(shared().map((r) => r.targets[0].id));
    expect(sharedWriters.size).toBeGreaterThan(1);
    expect(personal()).toHaveLength(1);
    expect(await f.contents(article)).toContain("Your own note.");
  });

  it("has one model write the personal notes of a reader who chose one", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const article = await mark(f);
    await f.read(article);
    expect(personal()).toHaveLength(1);
  });

  it("files the text under the reader's own tags in a call the shared run never sees", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await tag(f, "Hybrid offices");
    const article = await f.add(OWNER);
    await f.read(article);

    expect(tagging()).toHaveLength(1);
    expect(tagging()[0].prompt).toContain("Hybrid offices");
    expect(tagging()[0].prompt).toContain("remote work");
    for (const request of shared())
      expect(`${request.system}${request.prompt}`).not.toContain(
        "Hybrid offices",
      );
    expect(JSON.stringify(await f.commentaries())).not.toContain(
      "Hybrid offices",
    );
    expect(await tagsOf(f)).toEqual(["Hybrid offices"]);
    const links = await f.t.run((ctx) =>
      ctx.db
        .query("articleTags")
        .withIndex("by_article", (q) => q.eq("articleId", article))
        .collect(),
    );
    expect(links).toHaveLength(1);
  });

  it("asks nothing when the reader has no tags, or already has the topic", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.read(await f.add(OWNER));
    expect(tagging()).toEqual([]);

    const other = await f.add(OWNER, { content: `${TEXT} Another end.` });
    await f.read(other);
    expect(tagging()).toEqual([]);
    expect(await tagsOf(f)).toEqual(["remote work"]);
  });

  it("keeps the topics as given when the tag call fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await fixture();
    await f.key(OWNER);
    await tag(f, "Hybrid offices");
    model.generate.mockImplementation(async (request: Request) => {
      if (isTagging(request)) throw new Error("down");
      return answer(request);
    });
    const article = await f.add(OWNER);
    await f.read(article);
    expect(tagging()).toHaveLength(1);
    expect(await tagsOf(f)).toEqual(["Hybrid offices", "remote work"]);
  });
});

describe("an old article that is opened", () => {
  const OLD = "Written before readings were shared";
  async function old(
    f: Awaited<ReturnType<typeof fixture>>,
    userId: string,
    model: string,
    content = TEXT,
    url?: string,
  ) {
    const articleId = await f.add(userId, { content, url });
    await f.t.run(async (ctx) => {
      await metadataContext(ctx).db.patch("articles", articleId, {
        annotationStatus: "annotated",
      });
      await ctx.db.insert("annotations", {
        userId,
        articleId,
        type: "context",
        anchorText: "Sentence number 10 adds",
        anchorStartOffset: content.indexOf("Sentence number 10 adds"),
        anchorEndOffset:
          content.indexOf("Sentence number 10 adds") +
          "Sentence number 10 adds".length,
        content: OLD,
        relevanceScore: 0.9,
        wasViewed: false,
        wasDismissed: false,
        createdAt: Date.now(),
      });
      await ctx.db.insert("summaries", {
        userId,
        articleId,
        thesis: "Old thesis",
        gist: "Old gist",
        model,
        createdAt: Date.now(),
      });
    });
    return articleId;
  }

  it("keeps its old notes when its reader asks for more, and gets the shared reading written", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const articleId = await old(f, OWNER, HAIKU);
    const more = () => f.owner.action(api.actions.moreNotes.add, { articleId });
    expect(await more()).toBe(2);
    expect(await f.contents(articleId)).toEqual([...byHaiku, OLD]);
    expect(shared()).toHaveLength(1);
    expect(shared().some(isMore)).toBe(false);
    expect(personal()).toHaveLength(0);

    expect(await more()).toBe(1);
    expect(await f.contents(articleId)).toEqual([
      ...byHaiku,
      `More by ${HAIKU}`,
      OLD,
    ]);
  });

  it("takes the reading another reader paid for, without a model call of its own", async () => {
    const f = await fixture();
    await f.key(f.second);
    const mine = await old(f, OWNER, HAIKU);
    const theirs = await f.add(f.second);
    await f.read(theirs);
    expect(await f.contents(mine)).toEqual([OLD]);

    await f.visit("owner", mine);
    expect(await f.contents(mine)).toEqual(byHaiku);
    expect((await f.summary(mine))?.thesis).toBe("Old thesis");
    expect(shared()).toHaveLength(1);
  });

  it("keeps a reading by a stronger model, and has that reader's model rewrite the shared one", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.choose("owner", OPUS);
    const mine = await old(f, OWNER, OPUS);
    const theirs = await f.add(f.second);
    await f.read(theirs);

    await f.visit("owner", mine);
    expect(await f.contents(mine)).toEqual([OLD]);
    expect(shared().map((request) => request.targets[0].id)).toEqual([
      HAIKU,
      OPUS,
    ]);
    await f.visit("owner", mine);
    expect(await f.contents(mine)).toEqual(byOpus);
    await f.visit("reader", theirs);
    expect(await f.contents(theirs)).toEqual(byOpus);
    expect(shared()).toHaveLength(2);
  });

  it("keeps a reading by a stronger model when its reader now has a weaker one", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const mine = await old(f, OWNER, OPUS);
    const theirs = await f.add(f.second);
    await f.read(theirs);

    await f.visit("owner", mine);
    await f.visit("owner", mine);
    expect(await f.contents(mine)).toEqual([OLD]);
    expect(shared()).toHaveLength(1);
  });

  it("starts one reading when another reader has the same old text", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const mine = await old(f, OWNER, HAIKU);
    const theirs = await old(f, f.second, HAIKU);

    await f.visit("owner", mine);
    expect(shared()).toHaveLength(1);
    expect(await f.contents(mine)).toEqual([OLD]);
    await f.visit("owner", mine);
    await f.visit("reader", theirs);
    expect(await f.contents(mine)).toEqual(byHaiku);
    expect(await f.contents(theirs)).toEqual(byHaiku);
    expect(shared()).toHaveLength(1);
    expect(await f.commentaries()).toHaveLength(1);
  });

  it("spends nothing when nobody else has the text", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.choose("owner", OPUS);
    const mine = await old(f, OWNER, HAIKU);
    await old(f, f.second, HAIKU, `${TEXT} Another end.`);

    await f.visit("owner", mine);
    await f.visit("owner", mine);
    expect(requests()).toEqual([]);
    expect(await f.contents(mine)).toEqual([OLD]);
  });

  it("starts one reading when another reader has nearly the same old text", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const mine = await old(
      f,
      OWNER,
      HAIKU,
      TEXT,
      "https://www.example.com/post/",
    );
    const theirs = await old(
      f,
      f.second,
      HAIKU,
      `Subscribe. ${TEXT}`,
      "https://example.com/post?utm_source=mail",
    );

    await f.visit("owner", mine);
    expect(requests()).toEqual([]);
    await f.visit("reader", theirs);
    expect(shared()).toHaveLength(1);
    await f.visit("reader", theirs);
    await f.visit("owner", mine);
    expect(await f.contents(theirs)).toEqual(byHaiku);
    expect(await f.contents(mine)).toEqual(byHaiku);
    expect(shared()).toHaveLength(1);
  });

  it("spends nothing on two nearly equal copies of one reader", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await old(f, OWNER, HAIKU, TEXT, "https://example.com/post");
    const second = await old(
      f,
      OWNER,
      HAIKU,
      `Subscribe. ${TEXT}`,
      "https://example.com/post/",
    );

    for (const id of [first, second, first, second]) await f.visit("owner", id);
    expect(requests()).toEqual([]);
    expect(await f.contents(first)).toEqual([OLD]);
  });

  it("doesn't buy a failed reading again at every visit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await fixture();
    await f.key(OWNER);
    const mine = await old(f, OWNER, HAIKU);
    await old(f, f.second, HAIKU);
    model.generate.mockRejectedValue(new Error("down"));

    await f.visit("owner", mine);
    const calls = shared().length;
    expect(calls).toBeGreaterThan(0);
    await f.visit("owner", mine);
    await f.visit("owner", mine);
    expect(shared()).toHaveLength(calls);
    expect(await f.contents(mine)).toEqual([OLD]);
  });
});

describe("a reader who asks for more notes", () => {
  async function bothRead(firstModel = HAIKU, secondModel = HAIKU) {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    await f.choose("owner", firstModel);
    await f.choose("reader", secondModel);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.read(first);
    await f.read(second);
    const more = (who: "owner" | "reader") =>
      f[who].action(api.actions.moreNotes.add, {
        articleId: who === "owner" ? first : second,
      });
    return { ...f, first, secondArticle: second, more };
  }
  const withMore = [...byHaiku, `More by ${HAIKU}`];

  it("adds to the reading every reader of the text has, and each keeps what they did with the old notes", async () => {
    const f = await bothRead();
    const [hidden] = await f.margin(f.first);
    await f.owner.mutation(api.annotations.markDismissed, {
      annotationId: hidden._id,
    });

    expect(await f.more("owner")).toBe(1);
    const asked = shared().filter(isMore);
    expect(asked).toHaveLength(1);
    expect(asked[0].prompt).toContain(`First by ${HAIKU}`);
    expect(asked[0].prompt).not.toContain("Title given by");
    expect(asked[0].prompt).not.toContain("private-token");
    expect(await f.contents(f.first)).toEqual(withMore);
    const kept = (await f.margin(f.first)).find(
      (row) => row._id === hidden._id,
    );
    expect(kept?.wasDismissed).toBe(true);
    const [row] = await f.commentaries();
    expect(row.version).toBe(2);
    expect(row.runningUntil).toBeUndefined();

    expect(await f.contents(f.secondArticle)).toEqual(byHaiku);
    await f.visit("reader", f.secondArticle);
    expect(await f.contents(f.secondArticle)).toEqual(withMore);
    expect(shared()).toHaveLength(2);
  });

  it("adds notes where the reader is in a text longer than the first reading covers", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const body = Array.from(
      { length: 3600 },
      (_, i) => `Line ${i} of the long essay adds fact ${i * 3}.`,
    ).join(" ");
    const content = `${FIRST} ${body} ${LAST}`;
    const early = "Line 40 of the long essay adds fact 120";
    const late = "Line 3590 of the long essay adds fact 10770";
    expect(content.indexOf(late)).toBeGreaterThan(MAX_ARTICLE_CHARS);
    const articleId = await f.add(OWNER, { content });
    await f.read(articleId);
    expect(await f.contents(articleId)).toEqual([`First by ${HAIKU}`]);
    model.generate.mockImplementation(async (request) =>
      isMore(request)
        ? {
            modelId: HAIKU,
            object: {
              annotations: [
                note(early, "More near the start"),
                note(late, "More near the end"),
              ],
            },
          }
        : answer(request),
    );
    const more = (progress: number) =>
      f.owner.action(api.actions.moreNotes.add, { articleId, progress });
    const at = async (text: string) =>
      (await f.margin(articleId)).find((row) => row.content === text)
        ?.anchorStartOffset;

    expect(await more(0.99)).toBe(1);
    expect(shared().some(isMore)).toBe(false);
    expect(await f.contents(articleId)).toEqual([
      `First by ${HAIKU}`,
      `Last by ${HAIKU}`,
    ]);

    expect(await more(0.99)).toBe(1);
    const [asked] = shared().filter(isMore);
    expect(asked.prompt).toContain(late);
    expect(asked.prompt).not.toContain(early);
    expect(asked.prompt).toContain(`Last by ${HAIKU}`);
    expect(await at("More near the end")).toBe(content.indexOf(late));
    expect(await at("More near the start")).toBeUndefined();

    expect(await more(0.01)).toBe(1);
    const opening = shared().filter(isMore)[1];
    expect(opening.prompt).toContain(early);
    expect(opening.prompt).not.toContain(late);
    expect(await at("More near the start")).toBe(content.indexOf(early));
    expect((await f.contents(articleId)).sort()).toEqual([
      `First by ${HAIKU}`,
      `Last by ${HAIKU}`,
      "More near the end",
      "More near the start",
    ]);
  });

  it("adds notes at the end of a text whose last section was too long for one reading", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const size = 26_249;
    const filler = "claim ".repeat(size);
    const lines = Array.from({ length: 16 }, () => filler.slice(0, size));
    lines[0] = `${FIRST} ${filler}`.slice(0, size);
    lines[15] = `${filler.slice(0, size - LAST.length - 1)} ${LAST}`;
    const content = lines.join("\n");
    const eleven = 11 * (size + 1);
    expect(content.length - eleven).toBeGreaterThan(MAX_ARTICLE_CHARS);
    expect(content.indexOf(LAST)).toBeGreaterThan(eleven + MAX_ARTICLE_CHARS);
    const articleId = await f.add(OWNER, { content });
    await f.read(articleId);
    expect(await f.contents(articleId)).toEqual([`First by ${HAIKU}`]);

    expect(
      await f.owner.action(api.actions.moreNotes.add, {
        articleId,
        progress: 0.99,
      }),
    ).toBe(1);
    const last = (await f.margin(articleId)).find(
      (row) => row.content === `Last by ${HAIKU}`,
    );
    expect(last?.anchorStartOffset).toBe(content.indexOf(LAST));
    const asked = shared().at(-1);
    expect(asked?.prompt).toContain("This is section 13 of 13.");
    expect(asked?.prompt).toContain(LAST);
  });

  it("writes private notes when a reader's model is weaker than the shared reading", async () => {
    const f = await bothRead(OPUS, HAIKU);
    expect(await f.more("reader")).toBe(1);
    expect(shared().filter(isMore)).toHaveLength(1);
    const readerRows = await f.margin(f.secondArticle);
    const added = readerRows.find((row) => row.content === `More by ${HAIKU}`);
    expect(added).toBeDefined();
    expect(added?.commentaryId).toBeUndefined();
    const [row] = await f.commentaries();
    expect(row.version).toBe(1);
    await f.visit("owner", f.first);
    expect(await f.contents(f.first)).toEqual(byOpus);
    expect(await f.more("owner")).toBe(1);
    expect(await f.contents(f.first)).toEqual([...byOpus, `More by ${OPUS}`]);
  });

  it("adds nothing on a passage that has a note, and frees the reading for the next request", async () => {
    const f = await bothRead();
    model.generate.mockImplementation(async (request) =>
      isMore(request)
        ? {
            modelId: request.targets[0].id,
            object: { annotations: [note(FIRST, "The same passage again")] },
          }
        : answer(request),
    );
    expect(await f.more("owner")).toBe(0);
    expect(await f.contents(f.first)).toEqual(byHaiku);
    const [row] = await f.commentaries();
    expect(row.version).toBe(1);
    expect(row.runningUntil).toBeUndefined();
  });

  it("frees the reading when the request fails", async () => {
    const f = await bothRead();
    model.generate.mockRejectedValue(new Error("provider down"));
    await expect(f.more("owner")).rejects.toThrow();
    model.generate.mockImplementation(async (request) => answer(request));
    expect(await f.more("owner")).toBe(1);
  });

  it("waits while the reading is being written", async () => {
    const f = await bothRead();
    const [row] = await f.commentaries();
    await f.t.run((ctx) =>
      ctx.db.patch("sharedCommentaries", row._id, {
        runningUntil: Date.now() + 60_000,
      }),
    );
    await expect(f.more("owner")).rejects.toThrow(/being written/);
    expect(shared().some(isMore)).toBe(false);
  });

  it("stops at twice the notes a text of that length is given", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const articleId = await f.add(OWNER);
    await placeCommentary(f.t, {
      userId: OWNER,
      articleId,
      part: { scope: "article", index: 0 },
      margin: {
        notes: Array.from({ length: 10 }, (_, i) => {
          const anchorText = `Sentence number ${30 + i} adds`;
          return {
            type: "context" as const,
            anchorText,
            start: TEXT.indexOf(anchorText),
            content: `Note ${i}`,
            relevanceScore: 0.9,
          };
        }),
      },
    });
    await expect(
      f.owner.action(api.actions.moreNotes.add, { articleId }),
    ).rejects.toThrow(/as many notes/);
    expect(shared()).toHaveLength(0);
  });
});

describe("a book summary that two readers want at once", () => {
  const part = { scope: "unitSummary" as const, index: 0 };
  const source = "the same title and words";
  async function pair() {
    const f = await fixture();
    const mine = await f.add(OWNER);
    const theirs = await f.add(f.second);
    const ask = (who: "owner" | "reader", wanted = 1) =>
      f.t.mutation(internal.sharedCommentary.borrow, {
        userId: who === "owner" ? OWNER : f.second,
        articleId: who === "owner" ? mine : theirs,
        part,
        source,
        wanted,
      });
    const end = (run: number, unitSummary?: string) =>
      f.t.mutation(internal.sharedCommentary.lend, {
        source,
        part,
        run,
        written: unitSummary
          ? { rank: 1, model: HAIKU, unitSummary }
          : undefined,
      });
    return { ...f, ask, end };
  }

  it("is written by the first to ask, and the second waits for it", async () => {
    const f = await pair();
    expect(await f.ask("owner")).toEqual({ state: "write", run: 1 });
    expect(await f.ask("reader")).toEqual({ state: "wait", ms: 3_000 });
    expect(await f.ask("reader", 0)).toEqual({ state: "wait", ms: 3_000 });
    await f.end(1, "About part 1.");
    expect(await f.ask("reader")).toMatchObject({
      state: "ready",
      unitSummary: "About part 1.",
    });
    expect(await f.commentaries()).toHaveLength(1);
  });

  it("can be written by the second when the first fails or goes silent", async () => {
    const f = await pair();
    expect(await f.ask("reader", 0)).toEqual({ state: "none" });
    await f.ask("owner");
    await f.end(1);
    expect(await f.ask("reader")).toEqual({ state: "write", run: 2 });
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(await f.ask("owner")).toEqual({ state: "write", run: 3 });
    await f.end(2, "Late.");
    expect(await f.ask("reader")).toMatchObject({ state: "ready" });
    expect(await f.ask("owner", 3)).toEqual({ state: "wait", ms: 3_000 });
  });
});

describe("leaving", () => {
  it("keeps the reading for the other reader and removes it with the last one", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.read(first);
    await f.read(second);
    const remove = async (id: Id<"articles">) => {
      await f.t.run((ctx) => metadataContext(ctx).db.delete("articles", id));
      await runScheduled(f.t);
    };
    await remove(first);
    expect(await f.commentaries()).toHaveLength(1);
    expect(await f.contents(second)).toEqual(byHaiku);
    await remove(second);
    expect(await f.commentaries()).toEqual([]);
    expect(
      await f.t.run((ctx) => ctx.db.query("commentaryReaders").collect()),
    ).toEqual([]);
  });

  it("drops a reading when its only reader's text changes", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    await f.read(first);
    const changed = `${FIRST} ${FILLER} A new ending.`;
    await f.t.run((ctx) =>
      metadataContext(ctx).db.patch("articles", first, { content: changed }),
    );
    await f.read(first);
    expect(await f.commentaries()).toHaveLength(1);
    expect(await f.contents(first)).toEqual([`First by ${HAIKU}`]);
  });
});

describe("a third reader", () => {
  it("costs nothing", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const third = await addReader(f.t, { email: "third@example.com" });
    for (const userId of [OWNER, f.second, third.libraryId])
      await f.read(await f.add(userId));
    expect(shared()).toHaveLength(1);
    expect(await f.commentaries()).toHaveLength(1);
  });

  it("writes personal notes and tags for shared personalise even after an earlier manual state", async () => {
    const f = await fixture();
    await f.key(OWNER);
    await f.key(f.second);
    const first = await f.add(OWNER);
    const second = await f.add(f.second);
    await f.t.run((ctx) =>
      ctx.db.insert("manualAnnotationState", {
        userId: f.second,
        articleId: second,
        run: 1,
        input: "earlier",
        status: "complete",
        attempts: 1,
        leaseUntil: Date.now() - 1_000,
        published: true,
      }),
    );
    await f.read(first);
    await f.t.mutation(internal.sharedCommentary.place, {
      userId: f.second,
      articleId: second,
      part: { scope: "article", index: 0 },
    });
    const [holder] = await f.t.run((ctx) =>
      ctx.db
        .query("commentaryReaders")
        .withIndex("by_articleId_and_part", (q) => q.eq("articleId", second))
        .collect(),
    );
    if (!holder) {
      const [commentary] = await f.commentaries();
      await f.t.run((ctx) =>
        ctx.db.insert("commentaryReaders", {
          userId: f.second,
          articleId: second,
          part: { scope: "article", index: 0 },
          commentaryId: commentary._id,
          source: commentary.source,
          waiting: false,
          placed: { commentaryId: commentary._id, version: commentary.version },
        }),
      );
    }
    await f.t.action(internal.actions.sharedCommentary.personalise, {
      userId: f.second,
      articleId: second,
      part: { scope: "article", index: 0 },
    });
    const tags = await f.t.run((ctx) =>
      ctx.db
        .query("articleTags")
        .withIndex("by_article", (q) => q.eq("articleId", second))
        .collect(),
    );
    expect(tags.length).toBeGreaterThan(0);
  });

  it("marks a long article pending immediately on import when finished shared commentary exists", async () => {
    const f = await fixture();
    await f.key(OWNER);
    const first = await f.add(OWNER);
    await f.read(first);
    const created = await f.t.mutation(internal.articles.upsertExtracted, {
      userId: f.second,
      guid: "long-shared-guid",
      url: "https://example.com/shared",
      title: "Long shared copy",
      content: `${FIRST} ${FILLER} ${LAST}`,
      contentHtml: `<p>${FIRST}</p><p>${FILLER}</p><p>${LAST}</p>`,
      excerpt: FIRST,
      wordCount: 5_000,
      estimatedReadMinutes: 30,
    });
    const second = await f.t.run((ctx) => ctx.db.get(created.articleId));
    expect(second?.annotationStatus).toBe("pending");
  });

  it("reuses a shared article embedding on import without scheduling an embedding call", async () => {
    const f = await fixture();
    const vector = Array.from({ length: 1536 }, (_, i) => i / 1536);
    const first = await f.t.mutation(internal.articles.upsertExtracted, {
      userId: OWNER,
      guid: "embed-shared-1",
      url: "https://example.com/embed-shared",
      title: "Shared Embedding Piece",
      content: `${FIRST} ${FILLER} ${LAST}`,
      contentHtml: `<p>${FIRST}</p><p>${FILLER}</p><p>${LAST}</p>`,
      excerpt: FIRST,
      wordCount: 500,
      estimatedReadMinutes: 3,
    });
    const claimed = await f.t.mutation(internal.libraryIndex.claim, {
      articleId: first.articleId,
    });
    expect(claimed).not.toBeNull();
    if (!claimed) throw new Error("expected claim");
    await f.t.mutation(internal.libraryIndex.complete, {
      articleId: first.articleId,
      userId: OWNER,
      revision: claimed.revision,
      run: claimed.run,
      hash: claimed.hash,
      model: claimed.model,
      embedding: vector,
    });

    const second = await f.t.mutation(internal.articles.upsertExtracted, {
      userId: f.second,
      guid: "embed-shared-2",
      url: "https://example.com/embed-shared",
      title: "Shared Embedding Piece",
      content: `${FIRST} ${FILLER} ${LAST}`,
      contentHtml: `<p>${FIRST}</p><p>${FILLER}</p><p>${LAST}</p>`,
      excerpt: FIRST,
      wordCount: 500,
      estimatedReadMinutes: 3,
    });
    const stored = await f.t.run((ctx) => ctx.db.get(second.articleId));
    expect(stored?.libraryIndex?.status).toBe("ready");
    expect(stored?.embedding).toEqual(vector);
  });
});
