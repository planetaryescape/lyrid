import { articleSchema, strict } from "@marginalia/capture/contract";
import { Result, Schema } from "effect";

let mode = "ok";
const saved = new Map<string, string>();
const paragraph =
  "A durable capture stores extracted reading content before it sends a request. If the browser restarts or the reader is offline, the original article identity is reused, allowing the reader to acknowledge an existing article without creating a duplicate. ";
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 19348,
  async fetch(request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/article") {
      return new Response(
        `<!doctype html><html lang="en"><head><title>Capture smoke article</title></head><body><nav>Fixture navigation</nav><article><h1>Capture smoke article</h1>${Array.from({ length: 8 }, () => `<p>${paragraph}</p>`).join("")}</article></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    }
    if (url.pathname === "/mode" && request.method === "POST") {
      mode = url.searchParams.get("value") ?? "ok";
      return new Response("ok");
    }
    if (url.pathname === "/evidence") {
      return Response.json({ mode, uniqueArticles: saved.size });
    }
    if (url.pathname === "/api/v1/articles" && request.method === "POST") {
      if (request.headers.get("Authorization") !== "Bearer mrg_smokeFixture") {
        return Response.json(
          { code: "unauthorized", error: "Fixture token required" },
          { status: 401 },
        );
      }
      if (mode === "offline") return new Response("", { status: 503 });
      if (mode === "rate")
        return new Response("", {
          status: 429,
          headers: { "Retry-After": "60" },
        });
      const body: unknown = await request.json();
      const parsed = Schema.decodeUnknownResult(articleSchema)(body, strict);
      if (Result.isFailure(parsed)) return new Response("", { status: 400 });
      const old = saved.get(parsed.success.externalId);
      const id = old ?? `fixture${saved.size + 1}`;
      saved.set(parsed.success.externalId, id);
      return Response.json(
        {
          articleId: id,
          readUrl: `${server.url.origin}/read/${id}`,
          created: old === undefined,
        },
        { status: old ? 200 : 201 },
      );
    }
    if (/^\/read\/fixture\d+$/.test(url.pathname)) {
      return new Response(
        "Saved fixture article. This is not the production reader.",
      );
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Disposable capture fixture: ${server.url.origin}/article`);
