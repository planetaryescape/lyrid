import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller, type Dependencies } from "./controller";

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
    | "unsafe" = "ok";
  let failFinalWrite = false;
  let failWrites = false;
  let permission = true;
  const bodies: string[] = [];
  const articles = new Map<string, string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const body = await request.text();
      bodies.push(body);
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
      const { articleSchema } = await import("@marginalia/capture/contract");
      const article = articleSchema.parse(raw);
      const existing = articles.get(article.externalId);
      const id = existing ?? `fixture${articles.size + 1}`;
      articles.set(article.externalId, id);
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
  const deps: Dependencies = {
    async read() {
      const raw: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof raw === "object" && raw !== null && "outbox" in raw)
        return raw.outbox;
      return undefined;
    },
    async write(state) {
      if (failWrites) throw new Error("disk unavailable");
      if (failFinalWrite && articles.size > 0)
        throw new Error("disk interrupted");
      await writeFile(file, JSON.stringify({ outbox: state }));
    },
    hasPermission: async () => permission,
    transport: fetch,
    now: () => now,
    id: () => `${++next}`,
    fingerprint: async (value) =>
      createHash("sha256").update(value).digest("hex"),
  };
  let controller = new Controller(deps);
  const configure = (token = "mrg_fixture") =>
    controller.execute({
      type: "configure",
      origin: server.url.origin,
      token,
    });
  await configure();
  async function queue(
    title = "A readable article",
    html = "<p>Extracted article text</p>",
  ) {
    const status = await controller.execute({ type: "status" });
    return controller.execute({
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
    file,
    command: (input: unknown) => controller.execute(input),
    restart: () => {
      controller = new Controller(deps);
    },
    advance: (ms = 60_000) => {
      now += ms;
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
  s.restart();
  expect((await s.command({ type: "status" })).view?.items).toHaveLength(1);
  s.mode("lost");
  await s.command({ type: "pump" });
  expect(s.articles.size).toBe(1);
  s.restart();
  s.advance();
  s.mode("ok");
  const reply = await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
  expect(s.bodies[0]).toBe(s.bodies[1]);
  expect(s.articles.size).toBe(1);
  expect(reply.view?.items[0]?.status).toContain("Saved to reader");
  expect(await readFile(s.file, "utf8")).not.toContain("<p>");
});

test("a missing local success acknowledgement replays the exact saved identity", async () => {
  const s = await scenario();
  await s.queue();
  s.failFinalWrite(true);
  expect((await s.command({ type: "pump" })).ok).toBe(false);
  s.failFinalWrite(false);
  s.restart();
  s.advance();
  const reply = await s.command({ type: "pump" });
  expect(reply.view?.items[0]?.status).toContain("Saved to reader");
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
  s.restart();
  s.advance();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  await s.configure("mrg_anotherAccount");
  s.mode("ok");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.status,
  ).toContain("restore original");
  await s.configure();
  await s.command({ type: "retry", id: queued.view?.items[0]?.id });
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
});

test("Retry-After persists across restart and throttles other queued captures", async () => {
  const s = await scenario();
  await s.queue();
  await s.queue("Another article");
  s.mode("rate");
  await s.command({ type: "pump" });
  s.restart();
  s.advance(599_999);
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  s.advance(1);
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
    s.restart();
    s.advance(3_600_000);
  }
  expect(s.bodies).toHaveLength(6);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.status,
  ).toContain("exhausted");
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
  expect(result.view?.items[0]?.status).toContain("Unrecognized");
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain("mrg_fixture");
  expect(serialized).not.toContain("<p>");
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
  s.restart();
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
  s.advance(599_000);
  s.restart();
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(1);
  s.advance(1_000);
  s.mode("redirect");
  await s.command({ type: "pump" });
  expect(s.bodies).toHaveLength(2);
  expect(
    (await s.command({ type: "status" })).view?.items[0]?.readUrl,
  ).toBeNull();
});
