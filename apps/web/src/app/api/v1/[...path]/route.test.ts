import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const ctx = { params: Promise.resolve({ path: ["articles"] }) };

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://fixture.convex.site");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ok: true }, { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("public API v1 proxy", () => {
  it("returns 503 with no-store when Convex backend env vars are unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
    const res = await GET(
      new Request("https://reader.bhekani.com/api/v1/articles"),
      ctx,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects oversized POST payloads by UTF-8 byte length with no-store", async () => {
    const res = await POST(
      new Request("https://reader.bhekani.com/api/v1/articles", {
        method: "POST",
        headers: { "content-length": "3000000" },
        body: "{}",
      }),
      ctx,
    );
    expect(res.status).toBe(413);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards valid requests with Cache-Control: no-store", async () => {
    const res = await POST(
      new Request("https://reader.bhekani.com/api/v1/articles?limit=10", {
        method: "POST",
        headers: { Authorization: "Bearer mrg_test" },
        body: '{"url":"https://example.com"}',
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(fetch).toHaveBeenCalledWith(
      "https://fixture.convex.site/api/v1/articles?limit=10",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
