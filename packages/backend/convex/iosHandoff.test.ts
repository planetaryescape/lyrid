/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { secondReaderTest } from "../test/owner";
import { components } from "./_generated/api";
import {
  constantTimeEqual,
  IOS_HANDOFF_TTL_MS,
  pkceS256Challenge,
} from "./lib/iosHandoff";
import { newToken } from "./lib/tokens";

const modules = import.meta.glob("./**/*.ts");
const PASSWORD = "fixture-only-password-1234";
const ORIGIN = "https://reader.example.com";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function withAuthEnv() {
  vi.stubEnv(
    "BETTER_AUTH_SECRET",
    "fixture-only-secret-at-least-32-characters",
  );
  vi.stubEnv("SITE_URL", ORIGIN);
}

function cookieHeader(response: Response): string {
  const getSetCookie = (
    response.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const raw =
    typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
  return raw
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function signUpWithCookie(
  t: Awaited<ReturnType<typeof secondReaderTest>>["t"],
  email: string,
) {
  withAuthEnv();
  const response = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
    },
    body: JSON.stringify({ email, password: PASSWORD, name: "Reader" }),
  });
  expect(response.status).toBe(200);
  const cookie = cookieHeader(response);
  expect(cookie).toContain("session_token=");
  return cookie;
}

describe("iOS PKCE browser sign-in handoff", () => {
  it("computes RFC 7636 S256 challenges and constant-time equality", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(await pkceS256Challenge(verifier)).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });

  it("advertises browserPasskeySignIn capability without auth", async () => {
    const { t } = await secondReaderTest(modules);
    withAuthEnv();
    const response = await t.fetch("/api/auth/ios-handoff/capabilities", {
      method: "GET",
      headers: { Origin: ORIGIN },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ browserPasskeySignIn: true });
  });

  it("rejects unauthenticated handoff issuance", async () => {
    const { t } = await secondReaderTest(modules);
    withAuthEnv();
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);
    const response = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ challenge }),
    });
    expect(response.status).toBe(401);
  });

  it("issues a PKCE-bound single-use code and sets a live session cookie on redeem", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "handoff@example.com");
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(200);
    const { code } = (await issued.json()) as { code: string };
    expect(code.length).toBeGreaterThanOrEqual(32);

    const redeemed = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(redeemed.status).toBe(200);
    expect(await redeemed.json()).toEqual({ ok: true });
    const appCookie = cookieHeader(redeemed);
    expect(appCookie).toContain("session_token=");

    const sessionRes = await t.fetch("/api/auth/get-session", {
      method: "GET",
      headers: { Origin: ORIGIN, Cookie: appCookie },
    });
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as {
      user?: { email?: string };
    };
    expect(sessionBody?.user?.email).toBe("handoff@example.com");

    const replay = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(replay.status).toBe(400);
    expect(cookieHeader(replay)).toBe("");
  });

  it("burns the handoff code when redeemed with the wrong PKCE verifier", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "pkce@example.com");
    const verifier = newToken();
    const wrongVerifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(200);
    const { code } = (await issued.json()) as { code: string };

    const badRedeem = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier: wrongVerifier }),
    });
    expect(badRedeem.status).toBe(400);
    expect(cookieHeader(badRedeem)).toBe("");

    const laterGoodRedeem = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(laterGoodRedeem.status).toBe(400);
  });

  it("refuses issuance for disabled readers", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "disabled@example.com");
    const user = await t.query(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: "disabled@example.com" }],
    });
    expect(user).toBeTruthy();

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("readers")
        .withIndex("by_authId", (q) => q.eq("authId", String(user?._id)))
        .unique();
      if (row) await ctx.db.patch(row._id, { status: "disabled" });
    });

    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);
    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(403);
  });

  it("refuses redemption with no cookie when the reader is disabled after issuance", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(
      t,
      "disabled-redeem@example.com",
    );
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(200);
    const { code } = (await issued.json()) as { code: string };

    const user = await t.query(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: "disabled-redeem@example.com" }],
    });
    expect(user).toBeTruthy();
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("readers")
        .withIndex("by_authId", (q) => q.eq("authId", String(user?._id)))
        .unique();
      if (row) await ctx.db.patch(row._id, { status: "disabled" });
    });

    const redeemed = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(redeemed.status).toBe(403);
    expect(cookieHeader(redeemed)).toBe("");
  });

  it("allows only one concurrent redemption of the same handoff code", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "concurrent@example.com");
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(200);
    const { code } = (await issued.json()) as { code: string };

    const [first, second] = await Promise.all([
      t.fetch("/api/auth/ios-handoff/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ code, verifier }),
      }),
      t.fetch("/api/auth/ios-handoff/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ code, verifier }),
      }),
    ]);

    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400]);
    const cookies = [cookieHeader(first), cookieHeader(second)].filter(Boolean);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain("session_token=");
  });

  it("disables capabilities, issuance, and redemption when IOS_BROWSER_PASSKEY_HANDOFF is false", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "offswitch@example.com");
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    // Issue a code before disabling so we can verify redeem also respects the switch.
    const issuedBefore = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issuedBefore.status).toBe(200);
    const { code } = (await issuedBefore.json()) as { code: string };

    vi.stubEnv("IOS_BROWSER_PASSKEY_HANDOFF", "false");

    const capabilities = await t.fetch("/api/auth/ios-handoff/capabilities", {
      method: "GET",
      headers: { Origin: ORIGIN },
    });
    expect(capabilities.status).toBe(200);
    expect(await capabilities.json()).toEqual({ browserPasskeySignIn: false });

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(403);
    expect((await issued.json()) as { code?: string }).toMatchObject({
      code: "HANDOFF_DISABLED",
    });

    const redeemed = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(redeemed.status).toBe(403);
    expect(cookieHeader(redeemed)).toBe("");
  });

  it("rejects expired handoff codes", async () => {
    const { t } = await secondReaderTest(modules);
    const browserCookie = await signUpWithCookie(t, "expired@example.com");
    const verifier = newToken();
    const challenge = await pkceS256Challenge(verifier);

    vi.useFakeTimers();
    const start = Date.now();
    vi.setSystemTime(start);

    const issued = await t.fetch("/api/auth/ios-handoff/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: browserCookie,
      },
      body: JSON.stringify({ challenge }),
    });
    expect(issued.status).toBe(200);
    const { code } = (await issued.json()) as { code: string };

    vi.setSystemTime(start + IOS_HANDOFF_TTL_MS + 1_000);

    const redeemed = await t.fetch("/api/auth/ios-handoff/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ code, verifier }),
    });
    expect(redeemed.status).toBe(400);
    expect(cookieHeader(redeemed)).toBe("");
  });
});
