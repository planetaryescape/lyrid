import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { highlightInputSchema } from "@lyrid/capture/contract";
import { CaptureDelivery } from "@lyrid/capture/delivery";
import { Effect, Layer, ManagedRuntime, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { CaptureIdentity, ReaderPermission } from "./authority";
import { Controller, execute } from "./controller";
import {
  CaptureStorage,
  decodeState,
  encodeState,
  StorageUnavailable,
} from "./storage";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const release of cleanup.splice(0).reverse()) await release();
});

async function scenario() {
  const dir = await mkdtemp(join(tmpdir(), "marginalia-capture-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "storage.json");
  await writeFile(file, "{}");
  let now = 1_800_000_000_000;
  let next = 0;
  let mode:
    | "ok"
    | "lost"
    | "auth"
    | "rate"
    | "rate-date"
    | "redirect"
    | "unavailable"
    | "stall"
    | "oversize"
    | "empty"
    | "notes"
    | "shared"
    | "unsafe" = "ok";
  let failFinalWrite = false;
  let failWrites = false;
  let nextWrite:
    | {
        started: ReturnType<typeof Promise.withResolvers<void>>;
        released: ReturnType<typeof Promise.withResolvers<void>>;
        finished: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  let permission = true;
  const bodies: string[] = [];
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const articles = new Map<string, string>();
  const byUrl = new Map<
    string,
    { id: string; title: string; needsText?: boolean }
  >();
  const highlights = new Map<
    string,
    { id: string; articleId: string; text: string }
  >();
  const pdfImports = new Map<
    string,
    {
      status: "reading" | "ready" | "failed";
      articleId?: string;
      title?: string;
      failure?: string;
      error?: string;
    }
  >();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const body = await request.text();
      bodies.push(body);
      const where = new URL(request.url);
      if (where.pathname === "/api/v1/saved") {
        const page = byUrl.get(where.searchParams.get("url") ?? "");
        return page
          ? Response.json({
              saved: true,
              articleId: page.id,
              title: page.title,
              readUrl: `${server.url.origin}/read/${page.id}`,
              notes: 0,
              marks: 0,
              ...(page.needsText ? { needsText: true } : {}),
            })
          : Response.json({ saved: false });
      }
      if (request.method === "GET" && where.pathname.endsWith("/highlights")) {
        const articleId = where.pathname.split("/")[4] ?? "";
        if (mode === "auth") return new Response("", { status: 401 });
        return Response.json({
          articleId: mode === "unsafe" ? "a-different-copy" : articleId,
          title: "A readable article",
          highlights: [...highlights.values()]
            .filter((h) => h.articleId === articleId)
            .map((h) => ({
              id: h.id,
              kind: "highlight",
              text: h.text,
              paragraphIndex: 2,
              createdAt: now,
              occurrence: where.searchParams.has("anchors") ? 1 : undefined,
              paragraphHash: where.searchParams.has("anchors")
                ? "a".repeat(64)
                : undefined,
            })),
        });
      }
      if (
        request.method === "POST" &&
        /^\/api\/v1\/articles\/[^/]+\/(highlights|notes)$/.test(where.pathname)
      ) {
        const articleId = where.pathname.split("/")[4] ?? "";
        const payload = Schema.decodeUnknownSync(highlightInputSchema)(
          JSON.parse(body),
        );
        if (payload.text.includes("missing")) {
          return Response.json(
            {
              code: "passage_not_found",
              error: "That passage isn't in the saved article text.",
            },
            { status: 422 },
          );
        }
        const id = payload.highlightId ?? `hl-${highlights.size + 1}`;
        highlights.set(id, { id, articleId, text: payload.text });
        return Response.json(
          {
            id,
            noteId:
              where.pathname.endsWith("/notes") &&
              payload.note &&
              mode !== "empty"
                ? "kept-note"
                : undefined,
            articleId: mode === "unsafe" ? "wrong-reader-copy" : articleId,
            title: "A readable article",
            readUrl: `${server.url.origin}/read/${articleId}`,
            kind: "highlight",
            text: payload.text,
            paragraphIndex: 0,
            occurrence: 0,
            created: true,
          },
          { status: 201 },
        );
      }
      if (
        request.method === "DELETE" &&
        /^\/api\/v1\/articles\/[^/]+\/highlights\/[^/]+$/.test(where.pathname)
      ) {
        const hlId = where.pathname.split("/")[6] ?? "";
        if (!highlights.has(hlId)) return new Response("", { status: 404 });
        highlights.delete(hlId);
        return Response.json({ deleted: true });
      }
      if (request.method === "POST" && where.pathname === "/api/v1/links") {
        const payload = JSON.parse(body) as { externalId: string; url: string };
        const existing = byUrl.get(payload.url);
        if (existing && !existing.needsText) {
          return Response.json({
            articleId: existing.id,
            title: existing.title,
            readUrl: `${server.url.origin}/read/${existing.id}`,
            created: false,
            needsText: false,
            notes: 0,
            marks: 0,
          });
        }
        const needsText = payload.url.includes("paywall");
        const id = existing?.id ?? `article-${articles.size + 1}`;
        articles.set(payload.externalId, id);
        const title = needsText ? "paywall.example" : "Linked Essay";
        byUrl.set(payload.url, { id, title, needsText });
        return Response.json(
          {
            articleId: id,
            title,
            readUrl: `${server.url.origin}/read/${id}`,
            created: true,
            needsText,
          },
          { status: 201 },
        );
      }
      if (
        request.method === "POST" &&
        where.pathname === "/api/v1/pdfs/upload-url"
      ) {
        return Response.json({
          uploadUrl: `${server.url.origin}/upload/pdf`,
        });
      }
      if (request.method === "POST" && where.pathname === "/api/v1/pdfs") {
        const payload = JSON.parse(body) as {
          externalId: string;
          fileName: string;
          url?: string;
        };
        const importId = `imp-${pdfImports.size + 1}`;
        if (payload.fileName.includes("scanned")) {
          pdfImports.set(importId, {
            status: "failed",
            failure: "scanned",
            error:
              "This PDF looks like scanned images without selectable text.",
          });
        } else {
          const id = `article-${articles.size + 1}`;
          articles.set(payload.externalId, id);
          if (payload.url)
            byUrl.set(payload.url, { id, title: payload.fileName });
          pdfImports.set(importId, {
            status: "ready",
            articleId: id,
            title: payload.fileName,
          });
        }
        return Response.json({ status: "reading", importId }, { status: 202 });
      }
      if (
        request.method === "GET" &&
        where.pathname.startsWith("/api/v1/pdfs/")
      ) {
        const importId = where.pathname.split("/").at(-1) ?? "";
        const row = pdfImports.get(importId);
        if (!row) return new Response("", { status: 404 });
        return Response.json({
          importId,
          status: row.status,
          step: "point",
          ...(row.articleId
            ? {
                articleId: row.articleId,
                readUrl: `${server.url.origin}/read/${row.articleId}`,
                title: row.title,
              }
            : {}),
          ...(row.failure ? { failure: row.failure, error: row.error } : {}),
        });
      }
      if (request.method === "DELETE") {
        if (mode === "notes") return new Response("", { status: 409 });
        if (mode === "shared")
          return Response.json({ code: "has_share_link" }, { status: 409 });
        const id = where.pathname.split("/").at(-1);
        const found = [...articles.entries()].find(([, value]) => value === id);
        if (!found) return new Response("", { status: 404 });
        articles.delete(found[0]);
        for (const [key, value] of byUrl)
          if (value.id === id) byUrl.delete(key);
        return Response.json({ deleted: true });
      }
      if (mode === "stall") {
        request.signal.addEventListener("abort", () => cancelled.resolve(), {
          once: true,
        });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"articleId":'));
              started.resolve();
            },
            cancel() {
              cancelled.resolve();
            },
          }),
          { status: 201 },
        );
      }
      if (mode === "oversize")
        return new Response("x".repeat(8193), { status: 201 });
      if (mode === "empty") return new Response(null, { status: 201 });
      if (mode === "redirect") {
        return new Response("", {
          status: 307,
          headers: { Location: `${server.url.origin}/elsewhere` },
        });
      }
      if (mode === "auth") return new Response("", { status: 401 });
      if (mode === "rate")
        return new Response("", {
          status: 429,
          headers: { "Retry-After": "600" },
        });
      if (mode === "rate-date") {
        return new Response("", {
          status: 429,
          headers: { "Retry-After": new Date(now + 600_000).toUTCString() },
        });
      }
      if (mode === "unavailable") return new Response("", { status: 503 });
      if (mode === "unsafe")
        return Response.json({
          articleId: "fixture",
          created: true,
          readUrl: "https://attacker.example/read/fixture",
        });
      const raw: unknown = JSON.parse(body);
      const { articleSchema } = await import("@lyrid/capture/contract");
      const article = Schema.decodeUnknownSync(articleSchema)(raw, {
        onExcessProperty: "error",
      });
      const existing = articles.get(article.externalId);
      const id = existing ?? `fixture${articles.size + 1}`;
      articles.set(article.externalId, id);
      if (article.url) byUrl.set(article.url, { id, title: article.title });
      if (mode === "lost")
        return new Response("response lost", { status: 502 });
      return Response.json(
        {
          articleId: id,
          readUrl: `${server.url.origin}/read/${id}`,
          created: existing === undefined,
        },
        { status: existing ? 200 : 201 },
      );
    },
  });
  cleanup.push(async () => {
    await server.stop(true);
  });
  const storage = Layer.succeed(
    CaptureStorage,
    CaptureStorage.of({
      read: Effect.fn(function* () {
        const raw = yield* Effect.tryPromise({
          try: async () => {
            const stored: unknown = JSON.parse(await readFile(file, "utf8"));
            return Schema.decodeUnknownSync(
              Schema.Struct({
                outbox: Schema.optionalKey(Schema.Unknown),
              }),
            )(stored).outbox;
          },
          catch: () => new StorageUnavailable({ operation: "read" }),
        });
        return yield* decodeState(raw);
      }),
      write: Effect.fn(function* (state) {
        if (failWrites || (failFinalWrite && articles.size > 0))
          return yield* new StorageUnavailable({ operation: "write" });
        const encoded = yield* encodeState(state);
        yield* Effect.tryPromise({
          try: async () => {
            const barrier = nextWrite;
            nextWrite = undefined;
            barrier?.started.resolve();
            if (barrier) await barrier.released.promise;
            await writeFile(file, JSON.stringify({ outbox: encoded }));
            barrier?.finished.resolve();
          },
          catch: () => new StorageUnavailable({ operation: "write" }),
        });
      }),
    }),
  );
  const createRuntime = () =>
    ManagedRuntime.make(
      Controller.layer.pipe(
        Layer.provide([
          storage,
          Layer.succeed(ReaderPermission, {
            contains: () => Effect.sync(() => permission),
          }),
          Layer.succeed(CaptureIdentity, {
            next: () => Effect.sync(() => `${++next}`),
            binding: (origin, token) =>
              Effect.sync(() =>
                createHash("sha256")
                  .update(`${origin}\n${Redacted.value(token)}`)
                  .digest("hex"),
              ),
          }),
          CaptureDelivery.layer.pipe(
            Layer.provide(
              FetchHttpClient.layer.pipe(
                Layer.provide(
                  Layer.succeed(FetchHttpClient.RequestInit, {
                    redirect: "error",
                    credentials: "omit",
                    referrerPolicy: "no-referrer",
                  }),
                ),
              ),
            ),
          ),
        ]),
        Layer.provideMerge(TestClock.layer()),
      ),
    );
  let runtime = createRuntime();
  cleanup.push(() => runtime.dispose());
  await runtime.runPromise(TestClock.setTime(now));
  const command = (
    input: unknown,
    options?: { readonly signal?: AbortSignal },
  ) => runtime.runPromise(execute(input), options);
  const configure = (token = "mrg_fixture") =>
    command({
      type: "configure",
      origin: server.url.origin,
      token,
    });
  await configure();
  async function queue(
    title = "A readable article",
    html = "<p>Extracted article text</p>",
  ) {
    const status = await command({ type: "status" });
    return command({
      type: "enqueue",
      binding: status.view?.binding,
      page: {
        title,
        html,
        url: "https://example.com/article",
      },
    });
  }
  return {
    queue,
    configure,
    bodies,
    articles,
    byUrl,
    file,
    started: started.promise,
    cancelled: cancelled.promise,
    command,
    yield: () => runtime.runPromise(Effect.yieldNow),
    pauseNextWrite: () => {
      const barrier = {
        started: Promise.withResolvers<void>(),
        released: Promise.withResolvers<void>(),
        finished: Promise.withResolvers<void>(),
      };
      nextWrite = barrier;
      cleanup.push(async () => {
        barrier.released.resolve();
      });
      return {
        started: barrier.started.promise,
        finished: barrier.finished.promise,
        release: () => barrier.released.resolve(),
      };
    },
    restart: async () => {
      await runtime.dispose();
      runtime = createRuntime();
      await runtime.runPromise(TestClock.setTime(now));
    },
    advance: async (ms = 60_000) => {
      now += ms;
      await runtime.runPromise(TestClock.setTime(now));
    },
    mode: (value: typeof mode) => {
      mode = value;
    },
    failFinalWrite: (value: boolean) => {
      failFinalWrite = value;
    },
    failWrites: (value: boolean) => {
      failWrites = value;
    },
    permission: (value: boolean) => {
      permission = value;
    },
  };
}

test("persist before acceptance, restart discovery and lost-response deduplication", async () => {
  const s = await scenario();
  expect((await s.queue()).message).toContain("Queued locally");
  expect(s.bodies).toHaveLength(0);
  await s.restart();
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(1);
  s.mode("lost");
  await s.command({ type: "pump" });
  expect(s.articles.size).toBe(1);
  await s.restart();
  await s.advance();
  s.mode("ok");
  const reply = await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
  expect(s.bodies[0]).toBe(s.bodies[1]);
  expect(s.articles.size).toBe(1);
  expect(reply.view?.items[0]?.status).toContain("In your library.");
  expect(await readFile(s.file, "utf8")).not.toContain("<p>");
});

test("a missing local success acknowledgement replays the exact saved identity", async () => {
  const s = await scenario();
  await s.queue();
  s.failFinalWrite(true);
  expect((await s.command({ type: "pump" })).ok).toBe(false);
  s.failFinalWrite(false);
  await s.restart();
  await s.advance();
  const reply = await s.command({ type: "pump" });
  expect(reply.view?.items[0]?.status).toContain("In your library.");
  expect(s.articles.size).toBe(1);
  expect(s.bodies[0]).toBe(s.bodies[1]);
});

test("authorization stops the whole outbox, and token changes never rebind captures", async () => {
  const s = await scenario();
  const queued = await s.queue();
  await s.queue("Another article");
  s.mode("auth");
  const rejected = await s.command({ type: "pump" });
  expect(rejected.view?.authBlocked).toBe(true);
  await s.restart();
  await s.advance();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.configure("mrg_anotherAccount");
  s.mode("ok");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.status,
  ).toContain("Saved with different reader settings");
  await s.configure();
  await s.command({ type: "retry", id: queued.view?.items[0]?.id });
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
});

test("switching servers hides receipt titles and keeps pending articles on their original connection", async () => {
  const s = await scenario();
  await s.queue("Private reading");
  await s.command({ type: "pump" });
  await s.queue("Pending reading");
  const changed = await s.command({
    type: "configure",
    origin: "https://read.example.org:8443",
    token: "mrg_fixture",
  });
  expect(changed.view?.origin).toBe("https://read.example.org:8443");
  expect(changed.view?.items).toHaveLength(2);
  for (const row of changed.view?.items ?? []) {
    expect(row.title).toBe("Article from a previous connection");
    expect(row.readUrl).toBeNull();
    expect(row.canRetry).toBe(false);
    expect(row.canUndo).toBe(false);
  }
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.configure();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
});

test("Retry-After persists across restart and throttles other queued captures", async () => {
  const s = await scenario();
  await s.queue();
  await s.queue("Another article");
  s.mode("rate");
  await s.command({ type: "pump" });
  await s.restart();
  await s.advance(599_999);
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.advance(1);
  s.mode("ok");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
});

test("transient attempts are bounded and manually redriven without losing the payload", async () => {
  const s = await scenario();
  const queued = await s.queue();
  s.mode("unavailable");
  for (let i = 0; i < 9; i++) {
    await s.command({ type: "pump" });
    await s.restart();
    await s.advance(3_600_000);
  }
  expect(s.bodies).toHaveLength(6);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.status,
  ).toContain("Not sent after several tries");
  await s.command({ type: "retry", id: queued.view?.items[0]?.id });
  s.mode("ok");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(7);
  expect(s.bodies[0]).toBe(s.bodies[6]);
});

test("unsafe receipts stay pending, private capture removal and unreadable storage fail closed", async () => {
  const s = await scenario();
  const queued = await s.queue();
  s.mode("unsafe");
  const result = await s.command({ type: "pump" });
  expect(result.view?.items[0]?.readUrl).toBeNull();
  expect(result.view?.items[0]?.status).toContain(
    "The reader's reply wasn't understood",
  );
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain("mrg_fixture");
  expect(serialized).not.toContain("<p>");
  s.mode("empty");
  await s.command({ type: "retry", id: queued.view?.items[0]?.id });
  expect((await s.command({ type: "pump" })).view?.items[0]?.status).toContain(
    "The reader's reply wasn't understood",
  );
  await s.command({ type: "remove", id: queued.view?.items[0]?.id });
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(0);
  await s.queue();
  await s.command({ type: "clear" });
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(0);
  await writeFile(
    s.file,
    JSON.stringify({ outbox: { version: 99, privateText: "keep me" } }),
  );
  expect((await s.command({ type: "pump" })).ok).toBe(false);
  expect(await readFile(s.file, "utf8")).toContain("keep me");
});

test("repeat captures reuse an identical pending article across restarts and leave other saves alone", async () => {
  const s = await scenario();
  const first = await s.queue();
  const second = await s.queue("A different article");
  await s.restart();
  const repeated = await s.queue();
  expect(repeated.itemId).toBe(first.itemId);
  expect(repeated.itemId).not.toBe(second.itemId);
  expect(repeated.view?.items.map((item) => item.kind)).toEqual([
    "pending",
    "pending",
  ]);
  const revision = await s.queue("A readable article", "<p>Revised text</p>");
  expect(revision.itemId).not.toBe(first.itemId);
  const sent = await s.command({ type: "pump", id: repeated.itemId });
  expect(sent.view?.items.map((item) => item.kind)).toEqual([
    "saved",
    "pending",
    "pending",
  ]);
  expect(sent.view?.items[0]?.readUrl).toBeTruthy();
  expect(s.bodies).toHaveLength(1);
  await s.configure("mrg_separate");
  const other = await s.queue("A different article");
  expect(other.itemId).not.toBe(second.itemId);
  expect(other.view?.items[0]?.readUrl).toBeNull();
  expect(other.view?.items[0]?.kind).toBe("saved");
  expect(other.view?.items[1]?.canRetry).toBe(false);
});

test("clearing selected receipts keeps pending saves and newer receipts", async () => {
  const s = await scenario();
  const first = await s.queue("Earlier");
  await s.command({ type: "pump" });
  const second = await s.queue("Next");
  const third = await s.queue("Later");
  await s.command({ type: "pump", id: third.itemId });
  if (!first.itemId || !second.itemId || !third.itemId)
    throw new Error("Missing capture receipt");
  const cleared = await s.command({
    type: "clearReceipts",
    ids: [first.itemId, second.itemId],
  });
  expect(cleared.ok).toBe(true);
  expect(cleared.view?.items.map((item) => item.id)).toEqual([
    second.itemId,
    third.itemId,
  ]);
  expect(cleared.view?.items.map((item) => item.kind)).toEqual([
    "pending",
    "saved",
  ]);
  expect(s.articles.size).toBe(2);
});

test("queue limits refuse without evicting existing captures; concurrent operations serialize", async () => {
  const s = await scenario();
  await Promise.all(
    Array.from({ length: 20 }, (_, index) => s.queue(`Article ${index}`)),
  );
  const reply = await s.queue("Overflow");
  expect(reply.ok).toBe(false);
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(20);
  expect(s.bodies).toHaveLength(0);
});

test("storage failure cannot acknowledge acceptance or dispatch an uncheckpointed request", async () => {
  const s = await scenario();
  s.failWrites(true);
  expect((await s.queue()).ok).toBe(false);
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(0);
  s.failWrites(false);
  await s.queue();
  s.failWrites(true);
  expect((await s.command({ type: "pump" })).ok).toBe(false);
  expect(s.bodies).toHaveLength(0);
  s.failWrites(false);
  await s.restart();
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(1);
  s.permission(false);
  expect((await s.configure()).ok).toBe(false);
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(0);
});

test("byte admission does not evict earlier captures and changed extraction bindings refuse", async () => {
  const s = await scenario();
  for (let index = 0; index < 3; index++) {
    expect((await s.queue(`Large ${index}`, "x".repeat(1_900_000))).ok).toBe(
      true,
    );
  }
  expect((await s.queue("Overflow", "x".repeat(1_900_000))).ok).toBe(false);
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(3);
  const old = await s.command({ type: "status" });
  await s.configure("mrg_changed");
  expect(
    (
      await s.command({
        type: "enqueue",
        binding: old.view?.binding,
        page: {
          title: "Stale extraction",
          html: "<p>Private text</p>",
          url: "https://example.com",
        },
      })
    ).ok,
  ).toBe(false);
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(3);
});

test("HTTP-date rate limits persist and redirects never forward the bearer request", async () => {
  const s = await scenario();
  await s.queue();
  s.mode("rate-date");
  await s.command({ type: "pump" });
  await s.advance(599_000);
  await s.restart();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.advance(1_000);
  s.mode("redirect");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.readUrl,
  ).toBeNull();
});

test("a stalled response body is cancelled at the Effect deadline and retains its durable retry checkpoint", async () => {
  const s = await scenario();
  await s.queue();
  s.mode("stall");
  const pumping = s.command({ type: "pump" });
  await s.started;
  await s.advance(20_000);
  expect((await pumping).view?.items[0]?.status).toContain(
    "Waiting for a connection.",
  );
  await s.cancelled;
  await s.restart();
  s.mode("ok");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.advance(40_000);
  expect((await s.command({ type: "pump" })).view?.items[0]?.status).toContain(
    "In your library.",
  );
  expect(s.bodies[0]).toBe(s.bodies[1]);
});

test("caller cancellation releases serialization without erasing an uncertain attempt", async () => {
  const s = await scenario();
  await s.queue();
  s.mode("stall");
  const abort = new AbortController();
  const pumping = s.command({ type: "pump" }, { signal: abort.signal }).then(
    () => false,
    () => true,
  );
  await s.started;
  abort.abort();
  expect(await pumping).toBe(true);
  await s.cancelled;
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.status,
  ).toContain("Waiting for a connection.");
  await s.restart();
  await s.advance();
  s.mode("ok");
  expect((await s.command({ type: "pump" })).view?.items[0]?.status).toContain(
    "In your library.",
  );
  expect(s.bodies[0]).toBe(s.bodies[1]);
});

test("oversized receipts park durably and persisted credentials cannot be silently rebound", async () => {
  const s = await scenario();
  await s.queue();
  s.mode("oversize");
  expect((await s.command({ type: "pump" })).view?.items[0]?.status).toContain(
    "The reader's reply wasn't understood",
  );
  await s.restart();
  await s.advance();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  const original = await readFile(s.file, "utf8");
  const changed = original.replace("mrg_fixture", "mrg_tampered");
  await writeFile(s.file, changed);
  const reply = await s.command({ type: "status" });
  expect(reply.message).toContain("do not match");
  expect(JSON.stringify(reply)).not.toContain("mrg_");
  expect(await readFile(s.file, "utf8")).toBe(changed);
});

test("command boundaries reject extra fields without leaking tokens or changing captures", async () => {
  const s = await scenario();
  const reply = await s.command({
    type: "configure",
    origin: "https://example.com",
    token: "mrg_private",
    unexpected: true,
  });
  expect(reply.ok).toBe(false);
  expect(JSON.stringify(reply)).not.toContain("mrg_private");
  expect((await s.command({ type: "status" })).view?.origin).toContain(
    "127.0.0.1",
  );
});

test("cancelling a non-abortable storage write cannot release serialization before the commit", async () => {
  const s = await scenario();
  const status = await s.command({ type: "status" });
  const barrier = s.pauseNextWrite();
  const abort = new AbortController();
  let settled = false;
  const queued = s
    .command(
      {
        type: "enqueue",
        binding: status.view?.binding,
        page: {
          title: "A retained write",
          html: "<p>Private reading content</p>",
          url: "https://example.com/article",
        },
      },
      { signal: abort.signal },
    )
    .then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
  await barrier.started;
  abort.abort();
  await s.yield();
  expect(settled).toBe(false);
  const cleared = s.command({ type: "clear" });
  barrier.release();
  await barrier.finished;
  await queued;
  expect((await cleared).ok).toBe(true);
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(0);
});

test("a page already in the library is recognised without saving it again", async () => {
  const s = await scenario();
  const url = "https://example.com/article";
  expect((await s.command({ type: "lookup", url })).saved).toBeNull();
  await s.queue();
  await s.command({ type: "pump" });
  const after = await s.command({ type: "lookup", url });
  expect(after.saved?.title).toBe("A readable article");
  expect(after.saved?.readUrl).toContain("/read/");
  expect(s.articles.size).toBe(1);
});

test("canceling a pending send works offline and only removes the local copy", async () => {
  const s = await scenario();
  const queued = await s.queue();
  s.mode("unavailable");
  const reply = await s.command({ type: "cancelSend", id: queued.itemId });
  expect(reply.message).toContain("Canceled");
  expect(reply.view?.items).toHaveLength(0);
  expect(s.bodies).toHaveLength(0);
  expect(s.articles.size).toBe(0);
});

test("undo deletes a saved article and keeps one the reader wrote on or shared", async () => {
  const s = await scenario();
  const queued = await s.queue();
  const id = queued.view?.items[0]?.id;
  await s.command({ type: "pump" });
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.readUrl,
  ).toBeTruthy();
  s.mode("notes");
  const kept = await s.command({ type: "undo", id });
  expect(kept.undo).toBe("kept");
  expect(kept.message).toContain("written on this article");
  expect(kept.view?.items).toHaveLength(1);
  s.mode("shared");
  const shared = await s.command({ type: "undo", id });
  expect(shared.undo).toBe("failed");
  expect(shared.message).toContain("has a share link");
  expect(shared.view?.items).toHaveLength(1);
  s.mode("ok");
  const undone = await s.command({ type: "undo", id });
  expect(undone.undo).toBe("removed");
  expect(undone.view?.items).toHaveLength(0);
  expect(s.articles.size).toBe(0);
  expect(
    (await s.command({ type: "lookup", url: "https://example.com/article" }))
      .saved,
  ).toBeNull();
});

test("losing a reply never gives a queued save permission to delete by URL", async () => {
  const s = await scenario();
  const queued = await s.queue();
  const id = queued.itemId;
  s.mode("lost");
  await s.command({ type: "pump" });
  expect(s.articles.size).toBe(1);
  expect((await s.command({ type: "undo", id })).undo).toBe("kept");
  const canceled = await s.command({ type: "cancelSend", id });
  expect(canceled.view?.items).toHaveLength(0);
  expect(s.articles.size).toBe(1);
});

test("a late cancellation or duplicate receipt cannot undo an existing article", async () => {
  const s = await scenario();
  const queued = await s.queue();
  const id = queued.itemId;
  s.mode("lost");
  await s.command({ type: "pump" });
  s.mode("ok");
  await s.command({ type: "retry", id });
  await s.command({ type: "pump", id });
  const cancel = await s.command({ type: "cancelSend", id });
  expect(cancel.view?.items[0]?.kind).toBe("saved");
  expect(cancel.view?.items[0]?.canUndo).toBe(false);
  expect((await s.command({ type: "undo", id })).undo).toBe("kept");
  expect(s.articles.size).toBe(1);
});

test("manual retry sends the capture whose card was used", async () => {
  const s = await scenario();
  await s.queue("First article");
  const second = await s.queue("Second article");
  const id = second.view?.items[1]?.id;
  await s.command({ type: "retry", id });
  await s.command({ type: "pump", id });
  expect(s.bodies).toHaveLength(1);
  expect(JSON.parse(s.bodies[0] ?? "{}").title).toBe("Second article");
  expect(s.articles.size).toBe(1);
});

test("highlight creates, refuses unmatched passages, and undoes cleanly", async () => {
  const s = await scenario();
  await s.queue();
  await s.command({ type: "pump" });
  const saved = await s.command({
    type: "lookup",
    url: "https://example.com/article",
  });
  const articleId = saved.saved?.articleId;
  expect(articleId).toBeTruthy();

  const created = await s.command({
    type: "highlight",
    articleId,
    text: "A readable quote",
    prefix: "before",
    suffix: "after",
  });
  expect(created.ok).toBe(true);
  expect(created.highlight?.paragraphIndex).toBe(0);

  const missed = await s.command({
    type: "highlight",
    articleId,
    text: "missing sidebar text",
  });
  expect(missed.ok).toBe(false);
  expect(missed.reason).toBe("passage_not_found");

  const undone = await s.command({
    type: "undoHighlight",
    articleId,
    highlightId: created.highlight?.id,
  });
  expect(undone.undo).toBe("removed");

  const wrongBinding = await s.command({
    type: "highlight",
    articleId,
    text: "A readable quote",
    binding: "0".repeat(64),
  });
  expect(wrongBinding.ok).toBe(false);
});

test("a private note uses the note route, a stable key and a confirmed receipt", async () => {
  const s = await scenario();
  const binding = (await s.command({ type: "status" })).view?.binding;
  const request = {
    type: "highlight",
    articleId: "book",
    binding,
    text: "another morning",
    prefix: "before",
    suffix: "after",
    key: "attempt",
    note: "Wait for the bell.",
    highlightId: "known",
  };
  const response = await s.command(request);
  expect(response.highlight?.noteId).toBe("kept-note");
  expect(response.highlight?.id).toBe("known");
  expect(JSON.parse(s.bodies[0] ?? "")).toEqual({
    text: request.text,
    kind: "highlight",
    prefix: "before",
    suffix: "after",
    clientKey: "marginalia:chromium:attempt",
    note: request.note,
    highlightId: "known",
  });
  await s.command(request);
  expect(s.bodies[1]).toBe(s.bodies[0]);
  expect(await readFile(s.file, "utf8")).not.toContain(request.note);
  expect(JSON.stringify(response)).not.toContain(request.note);
  s.mode("empty");
  expect((await s.command(request)).ok).toBe(false);
  s.mode("unsafe");
  expect((await s.command(request)).ok).toBe(false);
  const count = s.bodies.length;
  for (const input of [
    { ...request, note: "   " },
    { ...request, note: "x".repeat(12_001) },
    { ...request, key: "" },
    { ...request, text: "é".repeat(16001) },
    { ...request, binding: "other" },
  ]) {
    expect((await s.command(input)).ok).toBe(false);
  }
  s.permission(false);
  expect((await s.command(request)).ok).toBe(false);
  expect(s.bodies.length).toBe(count);
});

test("only the current reader can restore the requested article's marks", async () => {
  const s = await scenario();
  const binding = (await s.command({ type: "status" })).view?.binding;
  await s.command({
    type: "highlight",
    articleId: "a",
    binding,
    text: "this one",
  });
  await s.command({
    type: "highlight",
    articleId: "other",
    binding,
    text: "that one",
  });
  const request = { type: "marks", articleId: "a", binding };
  expect((await s.command(request)).marks).toMatchObject([
    { text: "this one", occurrence: 1, paragraphHash: "a".repeat(64) },
  ]);
  const count = s.bodies.length;
  expect((await s.command({ ...request, binding: "bad" })).ok).toBe(false);
  expect(s.bodies.length).toBe(count);
  s.mode("unsafe");
  expect((await s.command(request)).marks).toBeUndefined();
  s.mode("auth");
  expect((await s.command(request)).view?.authBlocked).toBe(true);
});

test("an expired browser receipt cannot claim an article was removed", async () => {
  const s = await scenario();
  expect((await s.command({ type: "undo", id: "missing" })).undo).toBe("kept");
  expect(s.bodies.length).toBe(0);
});

test("saveLink saves extracted and placeholder links and supports undo", async () => {
  const s = await scenario();
  const extracted = await s.command({
    type: "saveLink",
    url: "https://example.com/essay",
  });
  expect(extracted.ok).toBe(true);
  expect(extracted.link?.needsText).toBe(false);
  expect(extracted.itemId).toBeTruthy();

  const undone = await s.command({ type: "undo", id: extracted.itemId });
  expect(undone.undo).toBe("removed");

  const paywall = await s.command({
    type: "saveLink",
    url: "https://paywall.example/locked",
  });
  expect(paywall.ok).toBe(true);
  expect(paywall.link?.needsText).toBe(true);
});

test("PDF upload URL, import start, status polling, and undo work through the controller", async () => {
  const s = await scenario();
  const grant = await s.command({
    type: "pdfUploadUrl",
    sha256: "a".repeat(64),
    size: 1024,
  });
  expect(grant.ok).toBe(true);
  expect(grant.uploadUrl).toContain("/upload/pdf");

  const started = await s.command({
    type: "startPdf",
    storageId: "st-1",
    fileName: "paper.pdf",
    url: "https://example.com/paper.pdf",
  });
  expect(started.ok).toBe(true);
  expect(started.pdfStart?.status).toBe("reading");
  const importId =
    started.pdfStart?.status === "reading" ? started.pdfStart.importId : "";
  const status = await s.command({
    type: "pdfStatus",
    importId,
    externalId: started.itemId,
  });
  expect(status.ok).toBe(true);
  expect(status.pdfStatus?.status).toBe("ready");
  expect(status.itemId).toBe(started.itemId);

  const undone = await s.command({ type: "undo", id: status.itemId });
  expect(undone.undo).toBe("removed");

  const scannedStart = await s.command({
    type: "startPdf",
    storageId: "st-2",
    fileName: "scanned.pdf",
  });
  const scannedId =
    scannedStart.pdfStart?.status === "reading"
      ? scannedStart.pdfStart.importId
      : "";
  const scannedStatus = await s.command({
    type: "pdfStatus",
    importId: scannedId,
  });
  expect(scannedStatus.pdfStatus?.status).toBe("failed");
  expect(scannedStatus.pdfStatus?.failure).toBe("scanned");
});
