/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ownerWithKey,
  saveTestCredential,
  secondReaderTest,
} from "../test/owner";
import { api, components } from "./_generated/api";
import { sourceHash } from "./lib/preparedRepresentation";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("library search HTTP results", () => {
  it("does not expose a model's exclusion explanation as a search result", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    const t = await ownerWithKey(modules);
    const embedding = Array.from({ length: 1536 }, () => 1);
    const [rejectedId, matchedId] = await t.run(async (ctx) => {
      const ids = [];
      for (const [guid, title] of [
        ["rejected", "Cows and methane"],
        ["matched", "Sleep in daily life"],
      ])
        ids.push(
          await ctx.db.insert("articles", {
            userId: "default_user",
            guid,
            url: `https://example.com/${guid}`,
            title,
            excerpt: title,
            embedding,
            extractionStatus: "extracted",
            annotationStatus: "annotated",
            createdAt: Date.now(),
          }),
        );
      return ids;
    });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/embeddings"))
        return Response.json({ data: [{ index: 0, embedding }] });
      if (!url.endsWith("/chat/completions"))
        throw new Error("Unexpected provider request");
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                matches: [
                  {
                    articleId: rejectedId,
                    relevant: true,
                    reason: "Not a match for life directly; omitted.",
                  },
                  {
                    articleId: matchedId,
                    relevant: true,
                    reason: "Explores sleep's role in daily life.",
                  },
                ],
              }),
            },
          },
        ],
      });
    });
    const response = await t.fetch("/api/library/search", {
      method: "POST",
      body: JSON.stringify({ question: "life" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Server-Timing")).toMatch(
      /ai;dur=\d+, embed;dur=\d+, retrieve;dur=\d+, rank;dur=\d+, total;dur=\d+/,
    );
    expect(await response.json()).toEqual({
      matches: [
        {
          articleId: matchedId,
          title: "Sleep in daily life",
          author: null,
          minutes: null,
          status: "Up next",
          reason: "Explores sleep's role in daily life.",
        },
      ],
    });
  });
});
const request = {
  mode: "explain",
  title: "An article",
  paragraphs: ["A passage"],
  selection: "A passage",
  paragraphIndex: 0,
};
function sse(lines: string[]) {
  return new Response(lines.map((line) => `data: ${line}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("companion HTTP streaming", () => {
  it("places a page selection against saved text and charges the shared answer budget", async () => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const { token } = await reader.action(api.apiTokens.create, {
      name: "Page",
      reading: true,
    });
    const articleId = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: readerLibraryId,
        guid: "stream",
        title: "A story",
        url: "https://example.org/story",
        content: "A bell. First a bell, then a bell again.",
        contentHtml: "<p>A bell.</p><p>First a bell, then a bell again.</p>",
        annotationStatus: "annotated",
        extractionStatus: "extracted",
        createdAt: Date.now(),
      }),
    );
    const ask = (text: string, extra = {}) =>
      t.fetch(`/api/v1/articles/${articleId}/ask`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          mode: "explain",
          passage: { text, prefix: "then a", suffix: "again." },
          sentence: "First a bell, then a bell again.",
          ...extra,
        }),
      });
    const missing = await ask("bell");
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ code: "no_service" });
    await saveTestCredential(t, readerLibraryId, "openrouter", "fixture-key");
    const prompts: string[] = [];
    let sent: { role: string; content: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body)).messages;
      prompts.push(sent.map((m) => m.content).join("\n"));
      return sse(['{"choices":[{"delta":{"content":"A sound."}}]}', "[DONE]"]);
    });
    const answer = await ask("bell");
    expect(await answer.text()).toBe("A sound.");
    expect(answer.headers.get("X-Companion-Model")).toBeTruthy();
    expect(prompts[0]).toContain('<highlighted_passage paragraph="¶2">');
    expect(prompts[0]).toContain(
      'First a bell, then a bell again." (occurrence 2',
    );
    expect(await (await ask("not in the saved text")).text()).toBe("A sound.");
    expect(prompts[1]).toContain("<highlighted_passage>");
    const followUp = await ask("bell", {
      mode: "ask",
      question: "And the second one?",
      history: [
        { role: "user", content: "Which bell?" },
        { role: "assistant", content: "The first." },
      ],
    });
    expect(await followUp.text()).toBe("A sound.");
    expect(sent.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(sent[1].content).toContain("Reader's question: Which bell?");
    expect(sent[3].content).toBe("And the second one?");
    await t.run(async (ctx) => {
      const budget = await ctx.db
        .query("readerLimits")
        .withIndex("by_userId_and_bucket", (q) =>
          q.eq("userId", readerLibraryId).eq("bucket", "ai"),
        )
        .unique();
      expect(budget?.count).toBe(4);
      if (budget) await ctx.db.patch(budget._id, { count: 30 });
    });
    const limited = await ask("bell");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(prompts).toHaveLength(3);
  });

  it("never sends another reader's selection to a dictionary service", async () => {
    const { t, owner, reader, readerLibraryId } =
      await secondReaderTest(modules);
    vi.stubEnv("AI_APPROVED_PROVIDERS", "openrouter");
    await saveTestCredential(
      t,
      readerLibraryId,
      "openrouter",
      "reader-test-key",
    );
    const calls = vi.fn(async () =>
      sse([
        '{"choices":[{"delta":{"content":"A musical instrument."}}]}',
        "[DONE]",
      ]),
    );
    vi.stubGlobal("fetch", calls);
    const options = {
      method: "POST",
      body: JSON.stringify({
        ...request,
        mode: "define",
        selection: "bass",
        sentence: "She played the bass.",
        paragraphs: ["She played the bass."],
      }),
    };
    const missing = await owner.fetch("/api/companion", options);
    expect(await missing.json()).toMatchObject({ code: "no_provider" });
    expect(calls).not.toHaveBeenCalled();
    const response = await reader.fetch("/api/companion", options);
    expect(await response.text()).toBe("A musical instrument.");
    expect(calls).toHaveBeenCalledExactlyOnceWith(
      "https://openrouter.ai/api/v1/chat/completions",
      expect.anything(),
    );
  });

  it("defines a word from an owned Bible summary without treating it as a scripture lemma", async () => {
    const t = await ownerWithKey(modules);
    await t.mutation(api.bible.setPreferences, { enabled: true });
    const articleId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("articles", {
        userId: "default_user",
        guid: "summary-define",
        url: "https://bible-api.com",
        title: "Colossians 2",
        content: "2:1 Public-domain WEB source words",
        contentHtml: "<p>Public-domain WEB source words</p>",
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: Date.now(),
        bible: {
          reference: "Colossians 2",
          translation: "web",
          copyright: "Public domain",
          displayVersionId: 111,
        },
      });
      await ctx.db.insert("summaries", {
        userId: "default_user",
        articleId: id,
        thesis: "The summary discusses ascetic regulations.",
        gist: "A generated summary, not a verse.",
        model: "fixture",
        createdAt: Date.now(),
      });
      return id;
    });
    const bodies: string[] = [];
    const lookups: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith("https://api.dictionaryapi.dev/")) {
          lookups.push(url);
          expect(init.body).toBeUndefined();
          return new Response("[]", { status: 404 });
        }
        bodies.push(String(init.body));
        return sse([
          '{"choices":[{"delta":{"content":"Ascetic: practicing strict self-denial."}}]}',
          "[DONE]",
        ]);
      }),
    );
    const response = await t.fetch("/api/companion", {
      method: "POST",
      body: JSON.stringify({
        ...request,
        articleId,
        mode: "define",
        summaryDefinition: true,
        paragraphIndex: null,
        paragraphs: ["Licensed-display-canary"],
        sentence: "Licensed-display-canary",
        selection: "ascetic",
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Ascetic:");
    expect(bodies.join("\n")).toContain(
      "Start with one short sentence that gives the meaning of the word or phrase as used here",
    );
    expect(bodies.join("\n")).toContain(
      "The summary discusses ascetic regulations.",
    );
    expect(bodies.join("\n")).not.toContain("Licensed-display-canary");
    expect(lookups).toEqual([
      "https://api.dictionaryapi.dev/api/v2/entries/en/ascetic",
    ]);
    const unmatched = await t.fetch("/api/companion", {
      method: "POST",
      body: JSON.stringify({
        ...request,
        articleId,
        mode: "define",
        summaryDefinition: true,
        paragraphIndex: null,
        paragraphs: ["Licensed-display-canary"],
        selection: "word absent from saved summary",
      }),
    });
    expect(unmatched.status).toBe(409);
    expect(await unmatched.text()).toContain("summary_selection_unavailable");
    expect(bodies).toHaveLength(1);
    const spanning = await t.fetch("/api/companion", {
      method: "POST",
      body: JSON.stringify({
        ...request,
        articleId,
        mode: "define",
        summaryDefinition: true,
        paragraphIndex: null,
        paragraphs: [],
        selection: "regulations. A generated summary",
      }),
    });
    expect(spanning.status).toBe(200);
    await spanning.text();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain(
      "Start with one short sentence that gives the meaning of the word or phrase as used here",
    );
  });
  it("replaces display-edition context with authoritative WEB and rejects retaining licensed DOM in preparation", async () => {
    const t = await ownerWithKey(modules);
    await t.mutation(api.bible.setPreferences, { enabled: true });
    const content = "3:16 Public-domain WEB source words";
    const contentHtml = `<p>${content}</p>`;
    const articleId = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: "default_user",
        guid: "display-web-boundary",
        url: "https://bible-api.com",
        title: "John 3:16",
        content,
        contentHtml,
        extractionStatus: "extracted",
        annotationStatus: "annotated",
        createdAt: Date.now(),
        bible: {
          reference: "John 3:16",
          translation: "web",
          copyright: "Public domain",
          displayVersionId: 111,
        },
      }),
    );
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return sse([
          '{"choices":[{"delta":{"content":"WEB study answer"}}]}',
          "[DONE]",
        ]);
      }),
    );
    const response = await t.fetch("/api/companion", {
      method: "POST",
      body: JSON.stringify({
        ...request,
        articleId,
        mode: "define",
        paragraphs: ["Licensed-display-canary"],
        selection: "Licensed-display-canary",
        sentence: "Licensed-display-canary",
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("WEB study answer");
    expect(bodies.join("\n")).toContain(content);
    expect(bodies.join("\n")).not.toContain("Licensed-display-canary");
    const prepared = await t.fetch("/api/companion/prepare", {
      method: "POST",
      body: JSON.stringify({
        articleId,
        sourceHash: await sourceHash(content, contentHtml),
        paragraphs: ["Licensed-display-canary"],
      }),
    });
    expect(prepared.status).toBe(409);
    expect(
      await t.run((ctx) => ctx.db.query("preparedArticles").take(5)),
    ).toEqual([]);
  });
  it("accepts a near-limit legacy local upload but sends only its bounded selected context to the provider", async () => {
    const t = await ownerWithKey(modules);
    let prompt = "";
    const provider = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      prompt = body.messages.find(
        (message: { role: string }) => message.role === "user",
      ).content;
      return sse([
        '{"choices":[{"delta":{"content":"Bounded answer."}}]}',
        "[DONE]",
      ]);
    });
    vi.stubGlobal("fetch", provider);
    const body = JSON.stringify({
      ...request,
      paragraphs: [`${"x".repeat(299_000)} selected ending`],
      paragraphIndices: [149],
      paragraphIndex: 149,
      selection: "selected ending",
    });
    expect(body.length).toBeGreaterThan(299_000);
    expect(body.length).toBeLessThan(300_000);
    const response = await t.fetch("/api/companion", { method: "POST", body });
    expect(await response.text()).toBe("Bounded answer.");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(prompt.length).toBeLessThan(25_000);
    expect(prompt).toContain("selected ending");
    expect(prompt).toContain("¶150");
  });

  it("keeps the legacy request-size limit on the new direct path", async () => {
    const t = await ownerWithKey(modules);
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    const response = await t.fetch("/api/companion", {
      method: "POST",
      headers: { Origin: "https://reader.example.com" },
      body: JSON.stringify({ ...request, paragraphs: ["x".repeat(300_001)] }),
    });
    expect(response.status).toBe(413);
    expect(provider).not.toHaveBeenCalled();
  });
  it.each([
    "companion",
    "companion/prepare",
    "library",
    "library/find",
    "library/search",
  ])("still checks live session revocation for direct /api/%s", async (path) => {
    const t = await ownerWithKey(modules);
    const identity = await t.run((ctx) => ctx.auth.getUserIdentity());
    if (!identity) throw new Error("Fixture missing identity");
    await t.mutation(components.betterAuth.adapter.deleteOne, {
      input: {
        model: "session",
        where: [{ field: "_id", value: String(identity.sessionId) }],
      },
    });
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    const response = await t.fetch(`/api/${path}`, {
      method: "POST",
      headers: { Origin: "https://reader.example.com" },
      body: JSON.stringify(request),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://reader.example.com",
    );
    expect(response.headers.get("Timing-Allow-Origin")).toBe(
      "https://reader.example.com",
    );
    expect(response.headers.get("Server-Timing")).toMatch(
      /^auth;dur=\d+, total;dur=\d+$/,
    );
    expect(provider).not.toHaveBeenCalled();
  });
  it.each([
    "companion",
    "library",
  ])("rejects untrusted origins before any paid work on /api/%s", async (path) => {
    const t = await ownerWithKey(modules);
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    const response = await t.fetch(`/api/${path}`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      body: JSON.stringify(request),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(response.headers.get("Server-Timing")).toBeNull();
    expect(provider).not.toHaveBeenCalled();
  });
  it("falls back after a network failure before the first token", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const provider = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network failed"))
      .mockResolvedValueOnce(
        sse([
          JSON.stringify({ choices: [{ delta: { content: "An answer." } }] }),
          "[DONE]",
        ]),
      );
    vi.stubGlobal("fetch", provider);
    const response = await (await ownerWithKey(modules)).fetch(
      "/api/companion",
      {
        method: "POST",
        body: JSON.stringify(request),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("An answer.");
    expect(provider).toHaveBeenCalledTimes(2);
    expect(response.headers.get("X-Companion-Model")).toBeTruthy();
    expect(response.headers.get("Server-Timing")).toMatch(
      /^auth;dur=\d+, budget;dur=\d+, parse;dur=\d+, ai;dur=\d+, retrieve;dur=\d+, attempt-1-failed;dur=\d+, first-token;dur=\d+, total;dur=\d+$/,
    );
  });
  it("fails an interrupted answer instead of completing it as a successful partial response", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sse([
          JSON.stringify({
            choices: [{ delta: { content: "Partial answer" } }],
          }),
          JSON.stringify({ error: { message: "Provider stopped" } }),
        ]),
      ),
    );
    const response = await (await ownerWithKey(modules)).fetch(
      "/api/companion",
      {
        method: "POST",
        body: JSON.stringify(request),
      },
    );
    await expect(response.text()).rejects.toThrow("interrupted");
  });
  it("rejects unauthenticated vault uploads before considering their data", async () => {
    vi.stubEnv("VAULT_INDEXER_API_KEY", "test-only");
    const response = await convexTest(schema, modules).fetch(
      "/api/vault/upload",
      { method: "POST", body: "{}" },
    );
    expect(response.status).toBe(401);
  });
});

describe("library search CORS", () => {
  const allowed = "https://reader.example.com";

  for (const path of ["find", "search"]) {
    it(`answers a /api/library/${path} preflight for the reader origin`, async () => {
      const t = convexTest(schema, modules);
      const response = await t.fetch(`/api/library/${path}`, {
        method: "OPTIONS",
        headers: {
          Origin: allowed,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization,content-type",
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(allowed);
      expect(response.headers.get("Access-Control-Allow-Headers")).toBe(
        "authorization, content-type",
      );
      expect(
        response.headers.get("Access-Control-Allow-Credentials"),
      ).toBeNull();
    });

    it(`gives /api/library/${path} no CORS headers to another origin`, async () => {
      const t = convexTest(schema, modules);
      const preflight = await t.fetch(`/api/library/${path}`, {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example" },
      });
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBeNull();
      const post = await t.fetch(`/api/library/${path}`, {
        method: "POST",
        headers: { Origin: "https://evil.example" },
        body: JSON.stringify({ question: "life" }),
      });
      expect(post.status).toBe(403);
      expect(post.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    it(`adds CORS headers to a signed-out /api/library/${path} error for the reader origin`, async () => {
      const t = convexTest(schema, modules);
      const post = await t.fetch(`/api/library/${path}`, {
        method: "POST",
        headers: { Origin: allowed },
        body: JSON.stringify({ question: "life" }),
      });
      expect(post.status).toBe(401);
      expect(post.headers.get("Access-Control-Allow-Origin")).toBe(allowed);
      expect(post.headers.get("Vary")).toBe("Origin");
    });
  }

  it("reads the allowed origins from READER_ORIGINS", async () => {
    vi.stubEnv("READER_ORIGINS", "https://staging.example");
    const t = convexTest(schema, modules);
    const staging = await t.fetch("/api/library/find", {
      method: "OPTIONS",
      headers: { Origin: "https://staging.example" },
    });
    expect(staging.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://staging.example",
    );
    const production = await t.fetch("/api/library/find", {
      method: "OPTIONS",
      headers: { Origin: allowed },
    });
    expect(production.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
