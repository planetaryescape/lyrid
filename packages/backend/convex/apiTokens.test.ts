/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveTestCredential, secondReaderTest } from "../test/owner";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ExternalNote } from "./lib/externalApi";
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
  it("shows a token once and omits its secret from the list", async () => {
    const { reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Mail on my laptop",
    });
    expect(token).toMatch(/^mrg_[A-Za-z0-9_-]{43}$/);
    const listed = await reader.query(api.apiTokens.list, {});
    expect(listed).toEqual([
      expect.objectContaining({
        name: "Mail on my laptop",
        reading: false,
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
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("readers")
        .withIndex("by_libraryId", (q) => q.eq("libraryId", readerLibraryId))
        .unique();
      if (row)
        await ctx.db.patch(row._id, {
          status: "active",
          deletingAt: Date.now(),
        });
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

  it("keeps an article while its share link works", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "App",
    });
    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    const link = { articleId, level: "margin" as const };
    await reader.mutation(api.shares.create, link);
    const refused = await undo(t, token, articleId);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "has_share_link" });
    expect(await t.run((ctx) => ctx.db.get(articleId))).not.toBeNull();
    await reader.mutation(api.shares.stop, link);
    expect((await undo(t, token, articleId)).status).toBe(200);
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

  it("keeps a passage and a private reader note together across retries and devices", async () => {
    const { t, reader, owner } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Browser",
    });
    const other = await owner.action(api.apiTokens.create, {
      name: "Another browser",
    });
    const { articleId } = await (
      await send(t, token, {
        ...EXTENSION_ARTICLE,
        html: "<p>We heard the bell before dawn.</p><p>First the bell, then the bell again.</p>",
      })
    ).json();
    const path = `/api/v1/articles/${articleId}`;
    const write = (body: ExternalNote, key = token) =>
      t.fetch(`${path}/notes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
      });
    const input = {
      text: "the bell",
      prefix: "then",
      suffix: "again.",
      note: 'A reminder <for me> & her.\n"Time"',
      clientKey: "marginalia:chromium:note-1",
    };
    expect((await write(input, other.token)).status).toBe(404);
    expect((await write({ ...input, note: "  " })).status).toBe(400);
    expect((await write({ ...input, clientKey: "" })).status).toBe(400);
    expect((await write({ ...input, note: "n".repeat(12_001) })).status).toBe(
      400,
    );
    expect((await write({ ...input, text: "Navigation" })).status).toBe(422);
    expect((await write({ ...input, prefix: "", suffix: "" })).status).toBe(
      422,
    );
    expect(
      await reader.query(api.highlights.listByArticle, { articleId }),
    ).toHaveLength(0);
    expect(
      await reader.query(api.userNotes.listByArticle, { articleId }),
    ).toHaveLength(0);

    const saved = await write(input);
    expect(saved.status).toBe(201);
    const receipt = await saved.json();
    expect(receipt).toMatchObject({
      articleId,
      id: expect.any(String),
      noteId: expect.any(String),
      text: input.text,
      paragraphIndex: 1,
      occurrence: 1,
      created: true,
    });
    const retry = await write(input);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ...receipt, created: false });
    const changed = await write({ ...input, note: "Changed" });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ noteId: receipt.noteId });
    const notes = await reader.query(api.userNotes.listByArticle, {
      articleId,
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      _id: receipt.noteId,
      highlightId: receipt.id,
      selectedText: input.text,
      paragraphIndex: 1,
      occurrence: 1,
      contentPlain: input.note,
      content:
        "<p>A reminder &lt;for me&gt; &amp; her.<br>&quot;Time&quot;</p>",
    });
    expect(
      await reader.query(api.userNotes.listPreviewsByArticle, {
        articleId,
        paginationOpts: { cursor: null, numItems: 10 },
      }),
    ).toMatchObject({
      page: [
        {
          _id: receipt.noteId,
          paragraphIndex: 1,
          occurrence: 1,
          contentPlain: input.note,
        },
      ],
    });
    expect(
      await owner.query(api.highlights.getPresentationById, {
        highlightId: receipt.id,
      }),
    ).toBeNull();
    expect(
      await reader.query(api.highlights.getPresentationById, {
        highlightId: "bad-id",
      }),
    ).toBeNull();
    expect(
      await reader.query(api.highlights.getPresentationById, {
        highlightId: receipt.id,
      }),
    ).toMatchObject({
      _id: receipt.id,
      text: input.text,
      paragraphIndex: 1,
      occurrence: 1,
    });
    expect(
      await owner.query(api.userNotes.getPreviewById, {
        noteId: receipt.noteId,
      }),
    ).toBeNull();
    expect(
      await reader.query(api.userNotes.getPreviewById, { noteId: "bad-id" }),
    ).toBeNull();
    expect(
      await reader.query(api.userNotes.getPreviewById, {
        noteId: receipt.noteId,
      }),
    ).toMatchObject({
      _id: receipt.noteId,
      highlightId: receipt.id,
      paragraphIndex: 1,
      occurrence: 1,
    });
    const restored = await t.fetch(`${path}/highlights?anchors=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const response = await restored.json();
    expect(response.highlights).toEqual([
      {
        id: receipt.id,
        kind: "highlight",
        text: input.text,
        paragraphIndex: 1,
        occurrence: 1,
        paragraphHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        createdAt: expect.any(Number),
      },
    ]);
    expect(JSON.stringify([response, receipt])).not.toContain("A reminder");
    expect(JSON.stringify(response)).not.toContain("First the");
    expect((await undo(t, token, articleId)).status).toBe(409);
    await reader.mutation(api.userNotes.update, {
      noteId: receipt.noteId,
      content: "<p>Edited.</p>",
      contentPlain: "Edited.",
    });
    expect((await write(input)).status).toBe(409);
    expect(
      await reader.query(api.userNotes.listByArticle, { articleId }),
    ).toMatchObject([{ contentPlain: "Edited." }]);
  });

  it("writes against an existing reader underline without moving it or making a second mark", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Browser",
    });
    const { articleId } = await (
      await send(t, token, EXTENSION_ARTICLE)
    ).json();
    const text = "shipped the same window";
    const highlightId = await reader.mutation(api.highlights.create, {
      articleId,
      kind: "underline",
      text,
      paragraphIndex: 0,
    });
    const write = (body: ExternalNote) =>
      t.fetch(`/api/v1/articles/${articleId}/notes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    const input = {
      text,
      highlightId,
      note: "Keep this",
      clientKey: "marginalia:chromium:note-underlined",
    };
    expect((await write({ ...input, highlightId: "bad-id" })).status).toBe(404);
    expect((await write({ ...input, text: "other" })).status).toBe(409);
    const response = await write(input);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      id: highlightId,
      noteId: expect.any(String),
      created: false,
      kind: "underline",
    });
    expect((await write(input)).status).toBe(200);
    expect(
      await reader.query(api.highlights.listByArticle, { articleId }),
    ).toHaveLength(1);
    expect(
      await reader.query(api.userNotes.listByArticle, { articleId }),
    ).toHaveLength(1);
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

function pageRequest(t: Fixture["t"], token: string, articleId: string) {
  return (method: string, route: string, body?: unknown) =>
    t.fetch(`/api/v1/articles/${articleId}/${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

const PAGE_ROUTES = [
  ["GET", "reading"],
  ["PATCH", "reading"],
  ["POST", "ask"],
  ["POST", "summary"],
  ["POST", "margin"],
  ["PATCH", "margin/item"],
  ["POST", "reading-notes"],
  ["PATCH", "reading-notes/item"],
  ["DELETE", "reading-notes/item"],
  ["PATCH", "reading-marks/item"],
  ["DELETE", "reading-marks/item"],
  ["POST", "kept"],
  ["DELETE", "kept/item"],
  ["POST", "lookups"],
] as const;

describe("reading on the original page", () => {
  it("checks reading access before validating the body or looking up any article, and lets old tokens disconnect", async () => {
    const { t, reader } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Old extension",
    });
    const call = pageRequest(t, token, "unknown");
    for (const [method, path] of PAGE_ROUTES) {
      const response = await call(method, path);
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "reading_access_needed",
      });
    }
    const revoke = await t.fetch("/api/v1/token", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(revoke.status).toBe(200);
    expect((await send(t, token)).status).toBe(401);
  });

  it("rejects another library's article and refuses items outside the article with the same answer", async () => {
    vi.useFakeTimers();
    const { t, reader, owner, readerLibraryId } =
      await secondReaderTest(modules);
    const mine = await reader.action(api.apiTokens.create, {
      name: "Mine",
      reading: true,
    });
    const theirs = await owner.action(api.apiTokens.create, {
      name: "Theirs",
      reading: true,
    });
    const { articleId } = await (await send(t, mine.token)).json();
    const { articleId: second } = await (
      await send(t, mine.token, {
        ...ARTICLE,
        url: "https://example.org/second",
        externalId: "second",
      })
    ).json();
    const foreign = pageRequest(t, theirs.token, articleId);
    const { articleId: theirsId } = await (
      await send(t, theirs.token, { ...ARTICLE, title: "Other library" })
    ).json();
    const other = pageRequest(t, mine.token, second);
    const noteId = await reader.mutation(api.userNotes.create, {
      articleId,
      selectedText: "",
      content: "<p>Mine</p>",
      contentPlain: "Mine",
    });
    const markId = await reader.mutation(api.highlights.create, {
      articleId,
      kind: "highlight",
      text: "shipped",
      paragraphIndex: 0,
    });
    const answerId = await reader.mutation(api.companionThreads.keep, {
      articleId,
      answerId: "one",
      selection: "",
      mode: "article",
      turns: [{ role: "assistant", content: "Kept" }],
    });
    const marginId = await t.run((ctx) =>
      ctx.db.insert("annotations", {
        articleId,
        userId: readerLibraryId,
        type: "crux",
        anchorText: "Why",
        anchorStartOffset: 0,
        anchorEndOffset: 3,
        content: "A point.",
        relevanceScore: 1,
        wasViewed: false,
        wasDismissed: false,
        createdAt: Date.now(),
      }),
    );
    const ops = [
      ["PATCH", `reading-notes/${noteId}`, { note: "Change" }],
      ["DELETE", `reading-notes/${noteId}`],
      ["PATCH", `reading-marks/${markId}`, { color: "pink" }],
      ["DELETE", `reading-marks/${markId}`],
      ["DELETE", `kept/${answerId}`],
      ["PATCH", `margin/${marginId}`, { viewed: true }],
      [
        "POST",
        "reading-notes",
        { clientKey: "reply", marginNoteId: marginId, note: "Reply" },
      ],
      ["POST", "kept", { marginNoteId: marginId }],
    ] as const;
    const request = pageRequest(t, mine.token, articleId);
    const source = async () =>
      (await (await request("GET", "reading")).json()).margin.notes[0].source;
    await t.run((ctx) => ctx.db.patch(marginId, { articleRefId: second }));
    expect(await source()).toMatchObject({
      title: ARTICLE.title,
      readUrl: expect.stringContaining(second),
    });
    await t.run((ctx) => ctx.db.patch(marginId, { articleRefId: theirsId }));
    expect(await source()).toBeNull();
    const denied = await foreign("GET", "reading");
    expect(denied.status).toBe(404);
    const refusal = await denied.json();
    for (const [method, path, body] of ops) {
      for (const call of [foreign, other]) {
        const response = await call(method, path, body);
        expect(response.status, path).toBe(404);
        expect(await response.json()).toEqual(refusal);
      }
    }
  });

  it("only serves extracted articles and lets a reader retry when a writing lease expires", async () => {
    vi.useFakeTimers();
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Page",
      reading: true,
    });
    const articleId = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: readerLibraryId,
        title: "Short story",
        guid: "story",
        url: ARTICLE.url,
        content: "A story.",
        extractionStatus: "failed",
        annotationStatus: "deferred",
        createdAt: Date.now(),
      }),
    );
    const call = pageRequest(t, token, articleId);
    for (const [method, path] of PAGE_ROUTES) {
      const response = await call(
        method,
        path,
        path === "ask"
          ? { mode: "article", question: "What happened?" }
          : undefined,
      );
      expect(response.status, path).toBe(422);
      expect(await response.json()).toMatchObject({ code: "not_supported" });
    }
    await t.run((ctx) =>
      ctx.db.patch(articleId, { extractionStatus: "extracted" }),
    );
    for (const path of ["summary", "margin"]) {
      const response = await call("POST", path);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "no_service" });
    }
    await saveTestCredential(t, readerLibraryId, "openrouter", "fixture-key");
    const read = async () => (await call("GET", "reading")).json();
    const ifDeferred = { ifDeferred: true };
    expect((await call("POST", "margin", ifDeferred)).status).toBe(202);
    expect(await read()).toMatchObject({ margin: { status: "writing" } });
    expect((await call("POST", "margin")).status).toBe(202);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("manualAnnotationState").first()).toBeNull();
      const jobs = await ctx.db.system.query("_scheduled_functions").take(5);
      expect(
        jobs.filter((job) => job.name.includes("generateForArticle")),
      ).toHaveLength(1);
      await ctx.db.patch(articleId, { annotationStatus: "skipped" });
    });
    expect(await (await call("POST", "margin", ifDeferred)).json()).toEqual({
      status: "none",
    });
    await t.run((ctx) =>
      ctx.db.insert("summaries", {
        userId: readerLibraryId,
        articleId,
        gist: "A short summary with no ideas yet.",
        model: "fixture",
        createdAt: Date.now(),
      }),
    );
    for (const path of ["summary", "margin"]) {
      expect((await call("POST", path)).status).toBe(202);
      expect((await call("POST", path)).status).toBe(202);
    }
    expect(await read()).toMatchObject({
      summary: { status: "writing" },
      margin: { status: "writing" },
    });
    await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").take(5);
      expect(jobs).toHaveLength(4);
      for (const table of [
        "fullSummaryState",
        "manualAnnotationState",
      ] as const) {
        const row = await ctx.db.query(table).unique();
        if (row) await ctx.db.patch(row._id, { leaseUntil: Date.now() - 1 });
      }
    });
    expect(await read()).toMatchObject({
      summary: { status: "ready" },
      margin: { status: "none" },
    });
    expect((await call("POST", "margin")).status).toBe(202);
    await t.run(async (ctx) => {
      const row = await ctx.db.query("manualAnnotationState").unique();
      if (row) await ctx.db.patch(row._id, { status: "failed" });
      await ctx.db.patch(articleId, { annotationStatus: "failed" });
    });
    expect(
      await reader.mutation(api.articles.annotateAhead, {
        articleIds: [articleId],
      }),
    ).toBe(0);
    expect(await (await call("POST", "margin", ifDeferred)).json()).toEqual({
      status: "failed",
    });
    expect((await call("POST", "margin")).status).toBe(202);
    expect(
      await t.run((ctx) => ctx.db.query("manualAnnotationState").unique()),
    ).toMatchObject({ status: "queued", attempts: 3 });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("manualAnnotationState").unique();
      if (row) await ctx.db.patch(row._id, { status: "failed" });
    });
    const spent = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("readerLimits").collect()).find(
          (row) => row.bucket === "ai",
        ),
      );
    const before = await spent();
    expect((await call("POST", "margin")).status).toBe(409);
    expect((await spent())?.count).toBe(before?.count);
  });

  it.each([
    {
      name: "a line break inside the passage",
      html: "<p>First bell<br>rings here.</p><p>Second bell rings there.</p>",
      content: "First bell rings here. Second bell rings there.",
      text: "bell rings",
      placed: "bellrings",
      index: 0,
    },
    {
      name: "a passage outside the paragraphs",
      html: "<div>Intro: the bell rings early.</div><p>Later, the bell rings late.</p>",
      content: "Intro: the bell rings early. Later, the bell rings late.",
      text: "the bell rings",
      placed: "the bell rings",
      index: null,
    },
    {
      name: "plain text that shows an entity",
      html: undefined,
      content: "Write &lt; in HTML.\n\nCheck 1 < 2.",
      text: "&lt;",
      placed: "&lt;",
      index: 0,
    },
  ])("does not move a margin note to other words: $name", async (sample) => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Page",
      reading: true,
    });
    const start = sample.content.indexOf(sample.text);
    const articleId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("articles", {
        userId: readerLibraryId,
        title: "Bells",
        guid: "bells",
        url: ARTICLE.url,
        content: sample.content,
        contentHtml: sample.html,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: Date.now(),
      });
      await ctx.db.insert("annotations", {
        articleId: id,
        userId: readerLibraryId,
        type: "cross_reference",
        anchorText: sample.text,
        anchorStartOffset: start,
        anchorEndOffset: start + sample.text.length,
        content: "An echo.",
        relevanceScore: 1,
        wasViewed: false,
        wasDismissed: false,
        createdAt: Date.now(),
      });
      return id;
    });
    const response = await pageRequest(t, token, articleId)("GET", "reading");
    expect((await response.json()).margin.notes[0].anchor).toMatchObject({
      text: sample.placed,
      paragraphIndex: sample.index,
    });
  });

  it("places repeated text from stored offsets, hides dismissed notes and keeps retries on one row", async () => {
    vi.useFakeTimers();
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Extension",
      reading: true,
    });
    const content =
      "Birds &amp; bells. The bell rings.\n\nThe bell rings. The bell rings.";
    const html =
      "<p>Birds &amp; bells. The bell rings.</p><p>The bell rings. The <em>bell</em> rings.</p>";
    const articleId = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: readerLibraryId,
        title: "Bells",
        guid: "bells",
        url: ARTICLE.url,
        content,
        contentHtml: html,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: Date.now(),
      }),
    );
    const call = pageRequest(t, token, articleId);
    const at = content.lastIndexOf("bell");
    const marginId = await t.run((ctx) =>
      ctx.db.insert("annotations", {
        articleId,
        userId: readerLibraryId,
        type: "cross_reference",
        anchorText: "bell",
        anchorStartOffset: at,
        anchorEndOffset: at + 4,
        content: "An echo.",
        notePath: "Private folder/Sound.md",
        noteExcerpt: "Echoes",
        relevanceScore: 1,
        wasViewed: false,
        wasDismissed: false,
        createdAt: Date.now(),
      }),
    );
    const markId = await reader.mutation(api.highlights.create, {
      articleId,
      text: "bell",
      kind: "underline",
      paragraphIndex: 1,
      occurrence: 1,
    });
    const rich = await reader.mutation(api.userNotes.create, {
      articleId,
      selectedText: "",
      content: "<p><strong>Rich</strong></p>",
      contentPlain: "Rich",
    });
    expect(
      (await call("PATCH", `reading-notes/${rich}`, { note: "Plain" })).status,
    ).toBe(409);
    const input = {
      clientKey: "reply",
      note: "Sounds right.",
      marginNoteId: marginId,
    };
    const keep = {
      answerId: "one",
      mode: "article",
      question: "What is this about?",
      turns: [
        { role: "user", content: "What is this about?" },
        { role: "assistant", content: "About bells." },
      ],
    };
    for (const body of [input, keep, { marginNoteId: marginId }]) {
      const path = "note" in body ? "reading-notes" : "kept";
      const first = await call("POST", path, body);
      expect(first.status).toBe(201);
      expect(await (await call("POST", path, body)).json()).toEqual(
        await first.json(),
      );
    }
    const read = async () => (await call("GET", "reading")).json();
    const page = await read();
    expect(page.paragraphs).toEqual([
      "Birds & bells. The bell rings.",
      "The bell rings. The bell rings.",
    ]);
    const anchor = {
      text: "bell",
      paragraphIndex: 1,
      occurrence: 1,
      paragraphHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    };
    expect(page.margin).toMatchObject({
      status: "ready",
      notes: [
        { id: marginId, anchor, source: { title: "Sound", readUrl: null } },
      ],
    });
    expect(page.marks).toMatchObject([{ id: markId, color: "cobalt", anchor }]);
    expect(page.notes).toMatchObject([
      { body: input.note, formatted: false, prompt: "An echo.", anchor },
      { formatted: true, anchor: null },
    ]);
    expect(page.kept).toMatchObject([
      { marginNoteId: marginId, anchor },
      {
        answerId: "one",
        anchor: null,
        question: keep.question,
        turns: keep.turns,
      },
    ]);
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query("companionThreads").collect()).find(
          (row) => row.answerId === "one",
        ),
      ),
    ).toMatchObject({ question: keep.question, turns: keep.turns.slice(1) });
    expect(JSON.stringify(page)).not.toMatch(
      /Private folder|embedding|<strong>/,
    );
    const other = "Who wrote it?";
    const turns = [{ role: "user", content: other }, keep.turns[1]];
    expect(
      (await call("POST", "kept", { ...keep, question: other, turns })).status,
    ).toBe(409);
    const said = (role: string, content: string) => ({ role, content });
    const follow = (question: string) =>
      call("POST", "kept", {
        ...keep,
        turns: [
          ...keep.turns,
          said("user", question),
          said("assistant", `Yes, ${question}`),
        ],
      });
    const long = "a".repeat(12_500);
    const parts = [long.slice(0, 12_000), long.slice(12_000)];
    const explain = async (
      answers: string[],
      replaces?: { answer: number; content: string }[],
    ) =>
      (
        await call("POST", "kept", {
          answerId: "long",
          mode: "explain",
          turns: answers.map((answer) => said("assistant", answer)),
          replaces,
        })
      ).json();
    const stored = (answers: string[]) => ({
      turns: answers.map((answer) => said("assistant", answer)),
    });
    expect(await explain(parts)).toMatchObject(stored(parts));
    const replaced = { answer: 1, content: long };
    for (const seen of [
      undefined,
      [{ ...replaced, content: "Older." }],
      [{ ...replaced, answer: 2 }],
    ])
      expect(await explain(["Shorter."], seen)).toMatchObject({
        code: "answer_changed",
      });
    expect(await explain(["Shorter."], [replaced])).toMatchObject(
      stored(["Shorter."]),
    );
    expect((await follow("first tab?")).status).toBe(201);
    expect((await follow("second tab?")).status).toBe(409);
    expect(
      (await call("PATCH", `reading-marks/${markId}`, { color: "yellow" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call("POST", "highlights", {
          text: "bell",
          kind: "underline",
          color: "pink",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("POST", "notes", {
          text: "Birds",
          note: "Test",
          clientKey: "test",
          color: "forest",
        })
      ).status,
    ).toBe(400);
    const colour = await call("POST", "highlights", {
      text: "Birds",
      color: "purple",
    });
    expect(await colour.json()).toMatchObject({ color: "purple" });
    await call("PATCH", `margin/${marginId}`, { dismissed: true });
    expect((await read()).margin.notes).toEqual([]);
    await call("PATCH", `margin/${marginId}`, { dismissed: false });
    expect((await read()).margin.notes).toMatchObject([{ id: marginId }]);
    await t.run((ctx) => ctx.db.patch(marginId, { anchorEndOffset: at + 3 }));
    expect((await read()).margin.notes[0].anchor).toMatchObject({
      paragraphIndex: null,
      occurrence: null,
      paragraphHash: null,
    });
  });
});
