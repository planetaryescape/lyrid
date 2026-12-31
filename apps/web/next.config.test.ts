import {
  getRedirectUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig, { localBackendSources } from "./next.config";

async function responseFor(url: string) {
  return unstable_getResponseFromNextConfig({ url, nextConfig });
}

describe("a backend on the same computer", () => {
  it("lets pages reach only a loopback backend without HTTPS", () => {
    expect(
      localBackendSources(["http://127.0.0.1:3210", "http://127.0.0.1:3211"]),
    ).toEqual({
      http: " http://127.0.0.1:3210 http://127.0.0.1:3211",
      all: " http://127.0.0.1:3210 http://127.0.0.1:3211 ws://127.0.0.1:3210 ws://127.0.0.1:3211",
    });
    expect(
      localBackendSources([
        "https://your-deployment.convex.cloud",
        "http://example.com",
        "not a url",
        undefined,
      ]),
    ).toEqual({ http: "", all: "" });
  });
});

describe("legacy Vercel alias redirect", () => {
  it("redirects page destinations to the canonical host and preserves the path and query", async () => {
    const response = await responseFor(
      "https://marginalia-drab.vercel.app/read/article-1?from=invite",
    );

    expect(response.status).toBe(307);
    expect(getRedirectUrl(response)).toBe(
      "https://reader.bhekani.com/read/article-1?from=invite",
    );
  });

  it("redirects the home page to the canonical root", async () => {
    const response = await responseFor("https://marginalia-drab.vercel.app/");

    expect(response.status).toBe(307);
    expect(getRedirectUrl(response)).toBe("https://reader.bhekani.com/");
  });

  it.each([
    "https://reader.bhekani.com/read/article-1",
    "http://localhost:3107/read/article-1",
    "https://reader.example.org/read/article-1",
    "https://another-project.vercel.app/read/article-1",
    "https://marginalia-drab.vercel.app.attacker.test/read/article-1",
    "https://marginalia-drabXvercelYapp/read/article-1",
    "https://marginalia-drab.vercel.app/api/auth/passkey",
    "https://marginalia-drab.vercel.app/api",
    "https://marginalia-drab.vercel.app/_next/static/chunk.js",
    "https://marginalia-drab.vercel.app/manifest.webmanifest",
    "https://marginalia-drab.vercel.app/sw.js",
    "https://marginalia-drab.vercel.app/.well-known/webauthn",
  ])("does not redirect %s", async (url) => {
    const response = await responseFor(url);

    expect(response.headers.get("location")).toBeNull();
  });

  it.each(["invite=private-token", "setup=private-token"])(
    "does not put the #%s fragment in the redirect location",
    async (fragment) => {
      const response = await responseFor(
        `https://marginalia-drab.vercel.app/#${fragment}`,
      );
      const location = getRedirectUrl(response);

      expect(location).toBe("https://reader.bhekani.com/");
      expect(location).not.toContain(fragment);
    },
  );
});

it("serves the Apple domain association as JSON on the reader domain", async () => {
  const response = await responseFor(
    "https://reader.bhekani.com/.well-known/apple-app-site-association",
  );
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("cross-origin-resource-policy")).toBe(
    "cross-origin",
  );
  expect(response.headers.get("location")).toBeNull();
});

it("sets global security headers and CSP on app routes", async () => {
  const response = await responseFor("https://reader.bhekani.com/");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cross-origin-opener-policy")).toBe(
    "same-origin-allow-popups",
  );
  expect(response.headers.get("cross-origin-resource-policy")).toBe(
    "same-origin",
  );
  expect(response.headers.get("strict-transport-security")).toBe(
    "max-age=63072000; includeSubDomains; preload",
  );
  expect(response.headers.get("permissions-policy")).toBe(
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=(self), screen-wake-lock=(self)",
  );
  const csp = response.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  expect(csp).toContain(
    "style-src 'self' 'unsafe-inline' https://cdn.youversion.com",
  );
  expect(csp).toContain("font-src 'self' data: https://cdn.youversion.com");
  expect(csp).toContain("worker-src 'self' blob:");
  expect(csp).toContain("connect-src 'self' https: wss:");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("base-uri 'self'");
  expect(csp).toContain("form-action 'self'");
});

it("serves immutable cache headers for offline-answers and phonon assets", async () => {
  for (const path of [
    "/phonon/0.8.1-en/model.q8.gguf",
    "/offline-answers/0.20.1/worker.js",
  ]) {
    const response = await responseFor(`https://reader.bhekani.com${path}`);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
  }
});

it("disables Next image optimization proxy and wildcard remotePatterns", () => {
  expect(nextConfig.images).toEqual({ unoptimized: true });
});
