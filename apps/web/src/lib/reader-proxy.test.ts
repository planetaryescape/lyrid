import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock("./auth-server", () => auth);

import { proxyReaderRequest } from "./reader-proxy";

const URL = "https://reader.example.com/api/reader/companion";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://fixture.convex.site");
  auth.getToken.mockResolvedValue("session-jwt");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("proxyReaderRequest", () => {
  it("rejects non-same-origin sec-fetch-site with 403 and no-store", async () => {
    const res = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: {
          origin: "https://reader.example.com",
          "sec-fetch-site": "cross-site",
        },
        body: "{}",
      }),
      "companion",
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(auth.getToken).not.toHaveBeenCalled();
  });

  it("rejects mutating requests missing both origin and sec-fetch-site: same-origin", async () => {
    const res = await proxyReaderRequest(
      new Request(URL, { method: "POST", body: "{}" }),
      "companion",
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("allows mutating requests with sec-fetch-site: same-origin even without origin", async () => {
    const res = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
        body: "{}",
      }),
      "companion",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("enforces UTF-8 byte cap via Content-Length and streaming bytes", async () => {
    const byHeader = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: {
          origin: "https://reader.example.com",
          "sec-fetch-site": "same-origin",
          "content-length": "50000",
        },
        body: "{}",
      }),
      "engagement",
    );
    expect(byHeader.status).toBe(413);
    expect(byHeader.headers.get("Cache-Control")).toBe("no-store");

    const multiByte = "😀".repeat(9000);
    expect(multiByte.length).toBeLessThan(32_000);
    const byStream = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: {
          origin: "https://reader.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: multiByte,
      }),
      "engagement",
    );
    expect(byStream.status).toBe(413);
    expect(byStream.headers.get("Cache-Control")).toBe("no-store");
  });

  it("sets Cache-Control: no-store on 401 and 503 errors", async () => {
    auth.getToken.mockResolvedValueOnce(undefined);
    const unauth = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: {
          origin: "https://reader.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: "{}",
      }),
      "companion",
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("no-store");

    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
    const unavailable = await proxyReaderRequest(
      new Request(URL, {
        method: "POST",
        headers: {
          origin: "https://reader.example.com",
          "sec-fetch-site": "same-origin",
        },
        body: "{}",
      }),
      "companion",
    );
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Cache-Control")).toBe("no-store");
  });
});
