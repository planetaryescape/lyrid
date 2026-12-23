/// <reference types="vite/client" />
import type { WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secondReaderTest } from "../test/owner";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ShareLevel } from "./lib/articleShares";
import { publicAddress, publicHtml, publicPlainText } from "./lib/publicText";

vi.mock("./lib/router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/router")>()),
  embedForLibrary: vi.fn().mockResolvedValue(null),
}));

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const FIRST = { cursor: null, numItems: 50 };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup(fields: Record<string, unknown> = {}) {
  const fixture = await secondReaderTest(modules);
  const articleId = await fixture.t.run(async (ctx) => {
    const articleId = await ctx.db.insert("articles", {
      userId: OWNER,
      guid: "https://example.com/post",
      url: "https://example.com/post?id=7&token=abc123&utm_source=mail#top",
      title: "A post",
      content: "The first claim. The second claim.",
      contentHtml: "<p>The first claim. The second claim.</p>",
      extractionStatus: "extracted",
      annotationStatus: "annotated",
      readingList: { source: "PRIVATE-LIST" },
      createdAt: 1,
      ...fields,
    });
    const row = { userId: OWNER, articleId, createdAt: 1 };
    const commentaryId = await ctx.db.insert("sharedCommentaries", {
      source: "hash",
      run: 1,
      version: 1,
      rank: 1,
      promptVersion: 1,
    });
    const note = {
      ...row,
      anchorText: "The first claim",
      anchorStartOffset: 0,
      anchorEndOffset: 15,
      relevanceScore: 0.9,
      wasViewed: false,
      wasDismissed: false,
    };
    const annotationId = await ctx.db.insert("annotations", {
      ...note,
      type: "assumption",
      content: "LYRID-NOTE",
      commentaryId,
    });
    await ctx.db.insert("annotations", {
      ...note,
      type: "question",
      content: "PERSONAL-QUESTION, see [mine](/read/abc)",
    });
    await ctx.db.insert("annotations", {
      ...note,
      type: "cross_reference",
      content: "PERSONAL-LINK",
      notePath: "VAULT-PATH.md",
      noteExcerpt: "VAULT-EXCERPT",
    });
    await ctx.db.insert("annotations", {
      ...note,
      type: "crux",
      content: "HIDDEN-NOTE",
      commentaryId,
      wasDismissed: true,
    });
    await ctx.db.insert("highlights", {
      ...row,
      kind: "highlight",
      text: "HIGHLIGHT",
    });
    await ctx.db.insert("highlights", {
      ...row,
      kind: "highlight",
      text: "LICENSED-HIGHLIGHT",
      licensedQuote: true,
    });
    const own = {
      ...row,
      selectedText: "The second claim",
      content: "<p>x</p>",
      updatedAt: 1,
    };
    await ctx.db.insert("userNotes", { ...own, contentPlain: "OWN-NOTE" });
    await ctx.db.insert("userNotes", {
      ...own,
      contentPlain: "OWN-REPLY",
      annotationId,
    });
    const thread = {
      ...row,
      mode: "ask" as const,
      selection: "The second claim",
      question: "OWN-QUESTION",
      updatedAt: 1,
    };
    await ctx.db.insert("companionThreads", {
      ...thread,
      turns: [{ role: "assistant", content: "KEPT-ANSWER" }],
      keptAt: 1,
    });
    await ctx.db.insert("companionThreads", {
      ...thread,
      turns: [{ role: "assistant", content: "UNKEPT-ANSWER" }],
    });
    await ctx.db.insert("reflections", {
      ...row,
      strongestPoint: "s",
      weakestAssumption: "w",
      credibleCounterview: "c",
      questionForYou: "REFLECTION-QUESTION",
      userResponse: "REFLECTION-RESPONSE",
    });
    await ctx.db.insert("summaries", {
      ...row,
      gist: "SUMMARY",
      model: "m",
    });
    return articleId;
  });
  return { ...fixture, articleId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const link = (
  { owner, articleId }: Setup,
  level: ShareLevel,
  fullText = true,
) => owner.mutation(api.shares.create, { articleId, level, fullText });

async function everythingAt({ t }: Setup, token: string) {
  const args = { token, paginationOpts: FIRST };
  return JSON.stringify({
    card: await t.query(api.shares.card, { token }),
    open: await t.query(api.shares.open, { token }),
    margin: await t.query(api.shares.marginNotes, args),
    highlights: await t.query(api.shares.highlights, args),
    notes: await t.query(api.shares.notes, args),
    answers: await t.query(api.shares.answers, args),
  });
}

const UNCHECKED = ["PERSONAL-QUESTION", "PERSONAL-LINK", "REFLECTION-QUESTION"];
const OWN = [
  '"HIGHLIGHT"',
  "OWN-NOTE",
  "OWN-REPLY",
  "OWN-QUESTION",
  "KEPT-ANSWER",
  "REFLECTION-RESPONSE",
];
const LYRID = ["LYRID-NOTE", "SUMMARY"];
const NEVER = [
  "HIDDEN-NOTE",
  "UNKEPT-ANSWER",
  "LICENSED-HIGHLIGHT",
  "VAULT-PATH",
  "VAULT-EXCERPT",
  "PRIVATE-LIST",
  "/read/",
  "abc123",
  OWNER,
];

describe("what a visitor without an account can read", () => {
  it.each([
    ["everything", [...LYRID, ...OWN], []],
    ["margin", LYRID, OWN],
    ["text", [], [...LYRID, ...OWN]],
  ] as const)("shares %s and nothing more", async (level, shown, hidden) => {
    const fixture = await setup();
    const seen = await everythingAt(fixture, await link(fixture, level));
    expect(seen).toContain("The first claim. The second claim.");
    for (const text of shown) expect(seen).toContain(text);
    for (const text of [...hidden, ...UNCHECKED, ...NEVER])
      expect(seen).not.toContain(text);
  });

  it("gives each level its own link and repeats the same one", async () => {
    const fixture = await setup();
    const all = await link(fixture, "everything");
    const text = await link(fixture, "text");
    expect(text).not.toBe(all);
    expect(await link(fixture, "everything")).toBe(all);
    expect(
      await fixture.owner.query(api.shares.links, {
        articleId: fixture.articleId,
      }),
    ).toEqual({
      kind: "article",
      everything: { token: all, fullText: true, takenDown: false },
      margin: null,
      text: { token: text, fullText: true, takenDown: false },
    });
  });

  it("shows margin notes that can quote other notes only after a check", async () => {
    const fixture = await setup();
    const { owner, reader, articleId } = fixture;
    const token = await link(fixture, "everything");
    const { page } = await owner.query(api.shares.unchecked, {
      articleId,
      paginationOpts: FIRST,
    });
    expect(page.map((note) => note.content)).toEqual([
      "PERSONAL-QUESTION, see mine",
      "PERSONAL-LINK",
    ]);
    const [first] = page;
    if (!first) throw new Error("No note");
    const choice = { articleId, noteIds: [first._id], question: true };
    await expect(
      reader.mutation(api.shares.allow, { ...choice, okToShare: true }),
    ).rejects.toThrow();
    await owner.mutation(api.shares.allow, { ...choice, okToShare: true });
    const seen = await everythingAt(fixture, token);
    expect(seen).toContain("PERSONAL-QUESTION");
    expect(seen).toContain("REFLECTION-QUESTION");
    expect(seen).not.toContain("PERSONAL-LINK");
    await owner.mutation(api.shares.allow, { ...choice, okToShare: false });
    expect(await everythingAt(fixture, token)).not.toContain("QUESTION, see");
  });
});

describe("a text that the sharer may not republish", () => {
  const long = {
    content: `The first claim. ${"Later words. ".repeat(200)}END`,
  };

  it("shows the opening and the original address, and not the text", async () => {
    const fixture = await setup({
      ...long,
      contentHtml: "<p>HTML-BODY</p>",
      wordCount: 400,
    });
    const token = await link(fixture, "everything", false);
    const seen = await everythingAt(fixture, token);
    expect(seen).toContain("The first claim.");
    expect(seen).toContain("https://example.com/post?id=7");
    expect(seen).toContain("LYRID-NOTE");
    expect(seen).not.toContain("END");
    expect(seen).not.toContain("HTML-BODY");
  });

  it("stops highlights before they add up to the article", async () => {
    const fixture = await setup({ ...long, wordCount: 1_000 });
    await fixture.t.run(async (ctx) => {
      for (let index = 0; index < 20; index++)
        await ctx.db.insert("highlights", {
          userId: OWNER,
          articleId: fixture.articleId,
          kind: "highlight",
          text: "word ".repeat(200),
          createdAt: 1,
        });
    });
    const token = await link(fixture, "everything", false);
    const { page, isDone } = await fixture.t.query(api.shares.highlights, {
      token,
      paginationOpts: FIRST,
    });
    expect(isDone).toBe(true);
    expect(page.map((row) => row.text).join("").length).toBeLessThanOrEqual(
      600,
    );
  });

  it("changes the same link when the sharer confirms the right", async () => {
    const fixture = await setup();
    const token = await link(fixture, "text", false);
    expect(await link(fixture, "text", true)).toBe(token);
    expect(await fixture.t.query(api.shares.open, { token })).toMatchObject({
      whole: true,
    });
  });
});

describe("reports", () => {
  it("lets a visitor report and only the owner act", async () => {
    const fixture = await setup();
    const { t, owner, reader, articleId } = fixture;
    const token = await link(fixture, "margin");
    const other = await link(fixture, "text");
    for (let index = 0; index < 12; index++)
      await t.mutation(api.shares.report, {
        token,
        reason: "copyright",
        detail: "x".repeat(2_000),
      });
    await expect(reader.query(api.shares.reported, {})).rejects.toThrow();
    const [row] = await owner.query(api.shares.reported, {});
    expect(row).toMatchObject({ title: "A post", takenDown: false });
    expect(row?.reports).toHaveLength(10);
    expect(row?.reports[0]?.detail).toHaveLength(1_000);
    const choice = { articleId, decision: "take_down" as const };
    await expect(reader.mutation(api.shares.decide, choice)).rejects.toThrow();
    await owner.mutation(api.shares.decide, choice);
    expect(await t.query(api.shares.open, { token })).toBeNull();
    expect(await t.query(api.shares.open, { token: other })).toBeNull();
    await owner.mutation(api.shares.stop, { articleId, level: "margin" });
    await expect(link(fixture, "margin")).rejects.toThrow("took this link");
    await expect(link(fixture, "everything")).rejects.toThrow("took this link");
    await owner.mutation(api.shares.decide, {
      articleId,
      decision: "put_back",
    });
    expect(await t.query(api.shares.open, { token })).not.toBeNull();
    expect(await owner.query(api.shares.reported, {})).toEqual([]);
  });

  it("keeps a take-down when the reader deletes the article and adds it again", async () => {
    const fixture = await setup({ textHash: "same-text" });
    const { t, owner, articleId } = fixture;
    const token = await link(fixture, "margin");
    await link(fixture, "text");
    await owner.mutation(api.shares.decide, {
      articleId,
      decision: "take_down",
    });
    expect(
      await owner.query(api.articles.deletionPreview, { articleId }),
    ).toMatchObject({ shared: false });
    await owner.mutation(api.articles.remove, { articleId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const add = (fields: Partial<WithoutSystemFields<Doc<"articles">>>) =>
      t.run((ctx) =>
        ctx.db.insert("articles", {
          userId: OWNER,
          guid: "new",
          url: "https://example.com/new",
          title: "Another title",
          content: "Some text.",
          extractionStatus: "extracted",
          annotationStatus: "annotated",
          createdAt: 2,
          ...fields,
        }),
      );
    const share = (id: Id<"articles">) =>
      owner.mutation(api.shares.create, { articleId: id, level: "text" });
    const sameAddress = await add({
      url: "http://www.example.com/post/?token=abc123&id=7&utm_medium=x",
    });
    const sameGuid = await add({ guid: "https://example.com/post" });
    const sameText = await add({ guid: "upload:2", textHash: "same-text" });
    for (const id of [sameAddress, sameGuid, sameText]) {
      await expect(share(id)).rejects.toThrow("took this link");
      expect(
        await owner.query(api.shares.links, { articleId: id }),
      ).toMatchObject({
        everything: null,
        margin: { takenDown: true },
        text: { takenDown: true },
      });
    }
    await share(await add({}));

    expect(await owner.query(api.shares.reported, {})).toMatchObject([
      { articleId, title: "A post", takenDown: true },
    ]);
    await owner.mutation(api.shares.decide, {
      articleId,
      decision: "put_back",
    });
    expect(await owner.query(api.shares.reported, {})).toEqual([]);
    expect(await t.query(api.shares.open, { token })).toBeNull();
    await share(sameAddress);
  });

  it("closes links and keeps a take-down when the extension undoes a book", async () => {
    const guid = "external:marginalia:chromium:book";
    const fixture = await setup({ guid, bookUnitCount: 1 });
    const { t, owner, articleId } = fixture;
    const undo = async (id: Id<"articles">) => {
      await t.run(async (ctx) => {
        for (const table of [
          "highlights",
          "userNotes",
          "companionThreads",
        ] as const)
          for (const row of await ctx.db.query(table).collect())
            await ctx.db.delete(table, row._id);
        for (const row of await ctx.db.query("reflections").collect())
          await ctx.db.delete("reflections", row._id);
      });
      expect(
        await t.mutation(internal.externalApi.deleteExternalArticle, {
          userId: OWNER,
          articleId: id,
        }),
      ).toEqual({ ok: true });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
    };
    const saveAgain = () =>
      t.run((ctx) =>
        ctx.db.insert("articles", {
          userId: OWNER,
          guid,
          url: "",
          title: "A book",
          content: "Some text.",
          bookUnitCount: 1,
          extractionStatus: "extracted",
          annotationStatus: "annotated",
          createdAt: 2,
        }),
      );
    const share = (id: Id<"articles">) =>
      owner.mutation(api.shares.create, { articleId: id, level: "margin" });

    await share(articleId);
    await undo(articleId);
    expect(
      await t.run((ctx) => ctx.db.query("articleShares").collect()),
    ).toEqual([]);

    const second = await saveAgain();
    await share(second);
    await owner.mutation(api.shares.decide, {
      articleId: second,
      decision: "take_down",
    });
    await undo(second);
    expect(await owner.query(api.shares.reported, {})).toMatchObject([
      { articleId: second, title: "A book", takenDown: true },
    ]);
    await expect(share(await saveAgain())).rejects.toThrow("took this link");
  });

  it("does not hold one reader's take-down against another", async () => {
    const fixture = await setup();
    const { t, owner, reader, readerLibraryId, articleId } = fixture;
    await link(fixture, "text");
    await owner.mutation(api.shares.decide, {
      articleId,
      decision: "take_down",
    });
    await owner.mutation(api.articles.remove, { articleId });
    const theirs = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: readerLibraryId,
        guid: "https://example.com/post",
        url: "https://example.com/post?id=7",
        title: "A post",
        content: "Some text.",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: 2,
      }),
    );
    expect(
      await reader.mutation(api.shares.create, {
        articleId: theirs,
        level: "text",
      }),
    ).toBeTruthy();
  });

  it("limits how many links another reader makes in a day", async () => {
    const { t, reader, readerLibraryId } = await setup();
    const ids = await t.run((ctx) =>
      Promise.all(
        Array.from({ length: 21 }, (_, index) =>
          ctx.db.insert("articles", {
            userId: readerLibraryId,
            guid: `g${index}`,
            url: "",
            title: "Theirs",
            content: "Text",
            extractionStatus: "extracted",
            annotationStatus: "annotated",
            createdAt: 1,
          }),
        ),
      ),
    );
    const create = (articleId: Id<"articles">) =>
      reader.mutation(api.shares.create, { articleId, level: "margin" });
    for (const id of ids.slice(0, 20)) await create(id);
    await expect(create(ids[20] as Id<"articles">)).rejects.toThrow();
  });
});

describe("when a link stops", () => {
  it("closes the level that the reader stopped and leaves the others", async () => {
    const fixture = await setup();
    const { t, owner, articleId } = fixture;
    const all = await link(fixture, "everything");
    const text = await link(fixture, "text");
    await owner.mutation(api.shares.stop, { articleId, level: "everything" });
    expect(await everythingAt(fixture, all)).not.toContain("claim");
    expect(await t.query(api.shares.open, { token: text })).not.toBeNull();
    expect(await link(fixture, "everything")).not.toBe(all);
  });

  it("closes every link when the article is deleted", async () => {
    const fixture = await setup();
    const { t, owner, articleId } = fixture;
    const shared = () =>
      owner.query(api.articles.deletionPreview, { articleId });
    expect(await shared()).toMatchObject({ shared: false });
    const token = await link(fixture, "everything");
    expect(await shared()).toMatchObject({ shared: true });
    await owner.mutation(api.articles.remove, { articleId });
    expect(await everythingAt(fixture, token)).not.toContain("claim");
    expect(
      await t.run((ctx) => ctx.db.query("articleShares").collect()),
    ).toEqual([]);
  });

  it("closes the links of a disabled library", async () => {
    const fixture = await setup();
    const { t, reader, readerLibraryId: libraryId } = fixture;
    await t.run((ctx) =>
      ctx.db.patch(fixture.articleId, { userId: libraryId }),
    );
    const token = await reader.mutation(api.shares.create, {
      articleId: fixture.articleId,
      level: "text",
    });
    expect(await t.query(api.shares.open, { token })).not.toBeNull();
    await t.run(async (ctx) => {
      const row = await ctx.db.query("readers").first();
      if (row) await ctx.db.patch(row._id, { status: "disabled" });
    });
    expect(await t.query(api.shares.open, { token })).toBeNull();
  });

  it("opens nothing for an unknown link", async () => {
    const { t } = await setup();
    expect(await t.query(api.shares.open, { token: "nope" })).toBeNull();
  });
});

describe("who can share", () => {
  it("refuses another reader and a visitor", async () => {
    const { t, reader, articleId } = await setup();
    const args = { articleId, level: "text" as const };
    await expect(reader.mutation(api.shares.create, args)).rejects.toThrow();
    await expect(reader.mutation(api.shares.stop, args)).rejects.toThrow();
    await expect(t.mutation(api.shares.create, args)).rejects.toThrow();
    expect(await reader.query(api.shares.links, { articleId })).toBeNull();
  });

  it("shares a reader's notes on a book and never its text", async () => {
    const fixture = await setup({
      bookUnitCount: 2,
      bookOutline: [{ title: "PART-ONE", minutes: 1 }],
    });
    await expect(link(fixture, "text")).rejects.toThrow("shared as text");
    const seen = await everythingAt(fixture, await link(fixture, "everything"));
    expect(seen).toContain("OWN-NOTE");
    expect(seen).toContain("PART-ONE");
    expect(seen).not.toContain("The first claim. The second claim.");
    expect(seen).not.toContain("example.com");
  });

  it("shares a Bible passage in full without a confirmation", async () => {
    const fixture = await setup({
      bible: {
        reference: "John 3:16",
        translation: "web",
        copyright: "Public domain",
      },
    });
    await fixture.t.run((ctx) =>
      ctx.db.insert("userSettings", {
        userId: OWNER,
        bibleEnabled: true,
        updatedAt: 1,
      }),
    );
    const token = await link(fixture, "text", false);
    expect(await fixture.t.query(api.shares.open, { token })).toMatchObject({
      kind: "passage",
      whole: true,
    });
  });
});

describe("adding a shared article", () => {
  const add = (
    client: Setup["reader"],
    token: string,
  ): Promise<{ articleId: Id<"articles"> }> =>
    client.action(api.actions.addSharedArticle.add, { token });

  it("copies the article and none of the sharer's work", async () => {
    const fixture = await setup();
    const { t, reader, readerLibraryId: libraryId } = fixture;
    const token = await link(fixture, "everything");
    const { articleId } = await add(reader, token);
    const [row, marks] = await t.run(async (ctx) => [
      await ctx.db.get(articleId),
      await Promise.all(
        (
          [
            "annotations",
            "highlights",
            "userNotes",
            "companionThreads",
          ] as const
        ).map((table) =>
          ctx.db
            .query(table)
            .withIndex("by_article", (q) => q.eq("articleId", articleId))
            .collect(),
        ),
      ),
    ]);
    expect(row).toMatchObject({
      userId: libraryId,
      title: "A post",
      url: "https://example.com/post?id=7",
    });
    expect(marks.flat()).toEqual([]);
    expect(await add(reader, token)).toEqual({ articleId });
  });

  it("fetches the original when the text was not shared", async () => {
    const fixture = await setup();
    const token = await link(fixture, "margin", false);
    const fetched = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetched);
    const { articleId } = await add(fixture.reader, token);
    vi.unstubAllGlobals();
    const row = await fixture.t.run((ctx) => ctx.db.get(articleId));
    expect(row).toMatchObject({
      userId: fixture.readerLibraryId,
      url: "https://example.com/post?id=7",
    });
    expect(row?.content ?? "").not.toContain("claim");
  });

  it("opens the sharer's own copy for the sharer", async () => {
    const fixture = await setup();
    const token = await link(fixture, "text");
    expect(await add(fixture.owner, token)).toEqual({
      articleId: fixture.articleId,
    });
  });

  it("needs an account and a working link", async () => {
    const fixture = await setup();
    const token = await link(fixture, "text");
    await expect(
      fixture.t.action(api.actions.addSharedArticle.add, { token }),
    ).rejects.toThrow();
    await expect(add(fixture.reader, "nope")).rejects.toThrow(
      "no longer works",
    );
  });
});

describe("account deletion", () => {
  it("removes every link of the library", async () => {
    const fixture = await setup();
    const { t, readerLibraryId: libraryId, articleId } = fixture;
    await t.run((ctx) =>
      ctx.db.insert("articleShares", {
        userId: libraryId,
        articleId,
        level: "text",
        token: "theirs",
        takenDownAt: 1,
        deletedArticle: { title: "A post", identity: ["key"] },
        createdAt: 1,
      }),
    );
    await fixture.reader.mutation(api.account.deleteMine, {
      confirmation: "DELETE",
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.run((ctx) => ctx.db.query("articleShares").collect()),
    ).toEqual([]);
  });
});

describe("personal parts of a text", () => {
  const clean = (html: string) => publicHtml(html, ["me@example.com"]);

  it.each([
    [
      '<p>Read <a href="https://a.com/x?utm_source=m&amp;p=1">this</a></p>',
      '<p>Read <a href="https://a.com/x?p=1">this</a></p>',
    ],
    ['<a href="https://a.com/unsubscribe/9">Leave</a>', "Leave"],
    [
      '<a href="https://a.com/z/9"><b>Unsubscribe</b></a>',
      "<b>Unsubscribe</b>",
    ],
    ['<a title="a>b" href="https://click.a.com/9">Go</a> on', "Go on"],
    ['<a href="mailto:me@example.com">Write</a>', "Write"],
    ['<a href="#note-1">1</a>', '<a href="#note-1">1</a>'],
    ['<img src="https://a.com/p.png" width="1" height="1">', ""],
    ['<img src="https://a.com/open/9.gif">', ""],
    [
      '<img src="https://a.com/p.png" alt="A" data-id="9" onerror="x">',
      '<img alt="A" src="https://a.com/p.png">',
    ],
    ["<!-- id 9 --><p data-who='9' style='x'>Hi</p>", "<p>Hi</p>"],
    ["<style>.a{}</style><p>2 < 3</p>", "<p>2 &lt; 3</p>"],
  ])("turns %s into %s", (html, expected) => {
    expect(clean(html)).toBe(expected);
  });

  it("hides the address of the sharer and keeps every offset", () => {
    const text =
      "To Me@Example.com: https://a.com/v?token=abc and https://a.com/ok end";
    const result = publicPlainText(text, ["me@example.com"]);
    expect(result).toHaveLength(text.length);
    expect(result).not.toMatch(/me@example|token/i);
    expect(result).toContain("https://a.com/ok end");
    expect(clean(`<p>${text}</p>`)).toBe(`<p>${result}</p>`);
  });
});

describe("the public address", () => {
  it.each([
    ["https://a.com/x?p=1#y", "https://a.com/x?p=1"],
    ["https://user:pw@a.com/x", "https://a.com/x"],
    ["https://a.com/x?access_token=1&email=me", "https://a.com/x"],
    ["mailto:reader-forwarded-email/1", null],
    ["", null],
    ["https://click.a.com/x", null],
  ])("turns %s into %s", (raw, expected) => {
    expect(publicAddress(raw)).toBe(expected);
  });
});
