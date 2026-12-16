/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { secondReaderTest } from "../test/owner";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { storedSha256AsHex } from "./lib/uploadFingerprint";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Fixture = Awaited<ReturnType<typeof secondReaderTest>>;

const ARTICLE = {
  externalId: "issue-42",
  title: "The quiet death of the three-pane layout",
  html: "<p>Why every RSS reader since 2002 shipped the same window.</p><script>alert(1)</script>",
  url: "https://example.com/three-pane",
  author: "Long Reads Weekly",
  publishedAt: 1_760_000_000_000,
};

function send(t: Fixture["t"], token: string | null, body: unknown = ARTICLE) {
  return t.fetch("/api/v1/articles", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function highlights(t: Fixture["t"], token: string, articleId: string) {
  return t.fetch(`/api/v1/articles/${articleId}/highlights`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

describe("personal API tokens", () => {
  it("shows a token once and lists only its name and last four characters", async () => {
    const { reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Mail on my laptop",
    });
    expect(token).toMatch(/^mrg_[A-Za-z0-9_-]{43}$/);
    const listed = await reader.query(api.apiTokens.list, {});
    expect(listed).toEqual([
      expect.objectContaining({
        name: "Mail on my laptop",
        last4: token.slice(-4),
        lastUsedAt: null,
      }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(token);
  });

  it("refuses requests without a valid token", async () => {
    const { t, reader } = await secondReaderTest(modules);
    expect((await send(t, null)).status).toBe(401);
    expect((await send(t, "mrg_not-a-real-token")).status).toBe(401);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    expect((await send(t, token.replace("mrg_", "xyz_"))).status).toBe(401);
  });

  it("stops a token working once it is revoked or its reader is disabled", async () => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const first = await reader.action(api.apiTokens.create, { name: "One" });
    const second = await reader.action(api.apiTokens.create, { name: "Two" });
    await reader.mutation(api.apiTokens.revoke, { tokenId: first.id });
    expect((await send(t, first.token)).status).toBe(401);
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("readers")
        .withIndex("by_libraryId", (q) => q.eq("libraryId", readerLibraryId))
        .unique();
      if (row) await ctx.db.patch(row._id, { status: "disabled" });
    });
    expect((await send(t, second.token)).status).toBe(401);
  });

  it("never lets one reader revoke another reader's token", async () => {
    const { owner, reader } = await secondReaderTest(modules);
    const { id } = await reader.action(api.apiTokens.create, { name: "Mine" });
    await expect(
      owner.mutation(api.apiTokens.revoke, { tokenId: id }),
    ).rejects.toThrow("Token not found");
  });
});

describe("sending an article in", () => {
  it("stores it once in the token's library, keyed by the sender's ID", async () => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    vi.stubEnv("SITE_URL", "https://reader.example.com");
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });

    const created = await send(t, token);
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body).toEqual({
      articleId: expect.any(String),
      readUrl: `https://reader.example.com/read/${body.articleId}`,
      created: true,
    });

    const again = await send(t, token, { ...ARTICLE, title: "Renamed" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({
      articleId: body.articleId,
      created: false,
    });

    const article = await t.run((ctx) =>
      ctx.db.get(body.articleId as Id<"articles">),
    );
    expect(article).toMatchObject({
      userId: readerLibraryId,
      guid: "external:issue-42",
      url: ARTICLE.url,
      title: ARTICLE.title,
      author: ARTICLE.author,
      publishedAt: ARTICLE.publishedAt,
    });
    expect(article?.contentHtml).not.toContain("<script");
  });

  it("accepts an article without a web address", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    const { url: _url, ...withoutUrl } = ARTICLE;
    const response = await send(t, token, withoutUrl);
    expect(response.status).toBe(201);
  });

  it("rejects a malformed article", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    for (const body of [
      { ...ARTICLE, html: "" },
      { ...ARTICLE, externalId: undefined },
      { ...ARTICLE, url: "javascript:alert(1)" },
    ])
      expect((await send(t, token, body)).status).toBe(400);
  });
});

describe("reading highlights back", () => {
  it("returns the article's highlights only to its own library", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    const mine = await reader.action(api.apiTokens.create, { name: "App" });
    const theirs = await owner.action(api.apiTokens.create, { name: "App" });
    const { articleId } = await (await send(t, mine.token)).json();
    await reader.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      text: "shipped the same window",
      paragraphIndex: 0,
    });

    const response = await highlights(t, mine.token, articleId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      articleId,
      title: ARTICLE.title,
      highlights: [
        {
          id: expect.any(String),
          kind: "highlight",
          text: "shipped the same window",
          paragraphIndex: 0,
          createdAt: expect.any(Number),
        },
      ],
    });

    expect((await highlights(t, theirs.token, articleId)).status).toBe(404);
    expect((await highlights(t, mine.token, "not-an-id")).status).toBe(404);
  });
});

describe("knowing and undoing an extension save", () => {
  const EXTENSION_ARTICLE = {
    ...ARTICLE,
    externalId: "marginalia:chromium:test-1",
  };

  function savedByUrl(t: Fixture["t"], token: string, url: string) {
    return t.fetch(`/api/v1/saved?url=${encodeURIComponent(url)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  function undo(t: Fixture["t"], token: string, articleId: string) {
    return t.fetch(`/api/v1/articles/${articleId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  it("says a page is saved, with the reader's own marks on it", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    expect((await savedByUrl(t, token, ARTICLE.url)).status).toBe(200);
    expect(await (await savedByUrl(t, token, ARTICLE.url)).json()).toEqual({
      saved: false,
    });

    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    await reader.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      text: "shipped the same window",
      paragraphIndex: 0,
    });
    await reader.mutation(api.userNotes.create, {
      articleId,
      selectedText: "shipped the same window",
      content: "<p>Every reader copied the window.</p>",
      contentPlain: "Every reader copied the window.",
    });

    const found = await (await savedByUrl(t, token, ARTICLE.url)).json();
    expect(found).toEqual({
      saved: true,
      articleId,
      title: ARTICLE.title,
      notes: 1,
      marks: 1,
      readUrl: expect.stringMatching(/\/read\/[a-zA-Z0-9_-]+$/),
    });
    expect((await savedByUrl(t, token, "not a url")).status).toBe(400);
  });

  it("undoes an extension save and nothing else", async () => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    expect((await undo(t, token, articleId)).status).toBe(200);
    expect(await (await savedByUrl(t, token, ARTICLE.url)).json()).toEqual({
      saved: false,
    });
    expect((await undo(t, token, articleId)).status).toBe(404);

    const other = await (
      await send(t, token, { ...ARTICLE, externalId: "some-other-app:1" })
    ).json();
    expect((await undo(t, token, other.articleId)).status).toBe(404);
    expect(await t.run((ctx) => ctx.db.get(other.articleId))).not.toBeNull();
  });

  it("keeps an article once the reader has written on it", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    await reader.mutation(api.userNotes.create, {
      articleId,
      selectedText: "shipped the same window",
      content: "<p>Mine.</p>",
      contentPlain: "Mine.",
    });
    expect((await undo(t, token, articleId)).status).toBe(409);
    expect(await t.run((ctx) => ctx.db.get(articleId))).not.toBeNull();
  });

  it("keeps one reader's save out of another's reach", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    const mine = await reader.action(api.apiTokens.create, { name: "App" });
    const theirs = await owner.action(api.apiTokens.create, { name: "App" });
    const { articleId } = await (
      await send(t, mine.token, EXTENSION_ARTICLE)
    ).json();
    expect((await undo(t, theirs.token, articleId)).status).toBe(404);
    expect(
      await (await savedByUrl(t, theirs.token, ARTICLE.url)).json(),
    ).toEqual({ saved: false });
    expect((await undo(t, mine.token, articleId)).status).toBe(200);
  });

  it("anchors highlights on the server, deduplicates by clientKey, and refuses unmatched passages", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    const mine = await reader.action(api.apiTokens.create, { name: "Ext" });
    const theirs = await owner.action(api.apiTokens.create, { name: "Other" });
    const { articleId } = await (
      await send(t, mine.token, {
        ...EXTENSION_ARTICLE,
        html: "<p>First line mentions craft twice: craft matters, craft endures.</p><p>Second paragraph has a quote to keep.</p>",
      })
    ).json();

    const create = (token: string, body: unknown) =>
      t.fetch(`/api/v1/articles/${articleId}/highlights`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

    const first = await create(mine.token, {
      text: "craft",
      prefix: "matters,",
      suffix: "endures.",
      clientKey: "marginalia:chromium:hl-1",
    });
    expect(first.status).toBe(201);
    const created = await first.json();
    expect(created).toMatchObject({
      articleId,
      kind: "highlight",
      text: "craft",
      paragraphIndex: 0,
      occurrence: 2,
      created: true,
    });

    const replay = await create(mine.token, {
      text: "craft",
      clientKey: "marginalia:chromium:hl-1",
    });
    expect(replay.status).toBe(200);
    expect((await replay.json()).id).toBe(created.id);

    const missing = await create(mine.token, {
      text: "Navigation sidebar link not in article",
    });
    expect(missing.status).toBe(422);

    const tooLargeUtf8 = await create(mine.token, {
      text: "é".repeat(16_001),
    });
    expect(tooLargeUtf8.status).toBe(400);

    const foreign = await create(theirs.token, {
      text: "Second paragraph",
    });
    expect(foreign.status).toBe(404);

    const removed = await t.fetch(
      `/api/v1/articles/${articleId}/highlights/${created.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${mine.token}` },
      },
    );
    expect(removed.status).toBe(200);

    const inReaderId = await reader.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      text: "Second paragraph",
      paragraphIndex: 1,
    });
    const refusedDelete = await t.fetch(
      `/api/v1/articles/${articleId}/highlights/${inReaderId}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${mine.token}` },
      },
    );
    expect(refusedDelete.status).toBe(404);
  });

  it("saves links with SSRF guards, deduplicates with tab saves, and upgrades placeholders in place", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Ext",
    });

    const saveLink = (body: unknown) =>
      t.fetch("/api/v1/links", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

    const local = await saveLink({
      externalId: "marginalia:chromium:link-local",
      url: "http://127.0.0.1/secret",
    });
    expect(local.status).toBe(400);

    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    const existing = await saveLink({
      externalId: "marginalia:chromium:link-dup",
      url: ARTICLE.url,
    });
    expect(existing.status).toBe(200);
    expect(await existing.json()).toMatchObject({
      articleId,
      created: false,
      needsText: false,
    });

    const unreachableUrl = "https://unreachable.invalid/essay";
    const kept = await saveLink({
      externalId: "marginalia:chromium:link-kept",
      url: unreachableUrl,
    });
    expect(kept.status).toBe(201);
    const keptBody = await kept.json();
    expect(keptBody.needsText).toBe(true);

    const lookupBefore = await (
      await savedByUrl(t, token, unreachableUrl)
    ).json();
    expect(lookupBefore).toMatchObject({
      saved: true,
      articleId: keptBody.articleId,
      needsText: true,
    });

    const upgraded = await send(t, token, {
      externalId: "marginalia:chromium:tab-upgrade",
      title: "Full Essay From Tab",
      html: "<p>Full essay text captured directly from the browser tab.</p>",
      url: unreachableUrl,
    });
    expect(upgraded.status).toBe(200);
    expect((await upgraded.json()).articleId).toBe(keptBody.articleId);

    const lookupAfter = await (
      await savedByUrl(t, token, unreachableUrl)
    ).json();
    expect(lookupAfter).toMatchObject({
      saved: true,
      articleId: keptBody.articleId,
      title: "Full Essay From Tab",
    });
    expect(lookupAfter.needsText).toBeUndefined();
  });

  it("issues PDF upload URLs, enforces limits, and tracks import status per reader", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    const mine = await reader.action(api.apiTokens.create, { name: "Ext" });
    const theirs = await owner.action(api.apiTokens.create, { name: "Other" });

    const huge = await t.fetch("/api/v1/pdfs/upload-url", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mine.token}`,
      },
      body: JSON.stringify({
        sha256: "a".repeat(64),
        size: 61 * 1024 * 1024,
      }),
    });
    expect(huge.status).toBe(413);

    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([pdfBytes], { type: "application/pdf" })),
    );
    const meta = await t.run((ctx) => ctx.db.system.get("_storage", storageId));
    const sha256 = storedSha256AsHex(meta?.sha256 ?? "");
    expect(sha256).not.toBeNull();

    const grantRes = await t.fetch("/api/v1/pdfs/upload-url", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mine.token}`,
      },
      body: JSON.stringify({ sha256, size: meta?.size ?? pdfBytes.byteLength }),
    });
    expect(grantRes.status).toBe(200);
    expect((await grantRes.json()).uploadUrl).toEqual(expect.any(String));

    const startRes = await t.fetch("/api/v1/pdfs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mine.token}`,
      },
      body: JSON.stringify({
        externalId: "marginalia:chromium:pdf-1",
        storageId,
        fileName: "paper.pdf",
        url: "https://example.com/paper.pdf",
      }),
    });
    expect(startRes.status).toBe(202);
    const { importId } = await startRes.json();
    expect(importId).toEqual(expect.any(String));

    const statusMine = await t.fetch(`/api/v1/pdfs/${importId}`, {
      headers: { Authorization: `Bearer ${mine.token}` },
    });
    expect(statusMine.status).toBe(200);
    expect(await statusMine.json()).toMatchObject({
      importId,
      status: "reading",
    });

    const statusTheirs = await t.fetch(`/api/v1/pdfs/${importId}`, {
      headers: { Authorization: `Bearer ${theirs.token}` },
    });
    expect(statusTheirs.status).toBe(404);
  });
});
