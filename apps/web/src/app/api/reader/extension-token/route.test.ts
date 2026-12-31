import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock("@/lib/auth-server", () => auth);

const convex = vi.hoisted(() => ({
  action: vi.fn(),
  setAuth: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth(token: string) {
      convex.setAuth(token);
    }
    action(...args: unknown[]) {
      return convex.action(...args);
    }
  },
}));

import { POST } from "./route";

const URL = "https://reader.example.com/api/reader/extension-token";

function connect(headers: Record<string, string> = {}) {
  return POST(
    new Request(URL, {
      method: "POST",
      headers: { "x-marginalia-extension": "connect", ...headers },
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://fixture.convex.cloud");
  auth.getToken.mockResolvedValue("session-jwt");
  convex.action.mockResolvedValue({ token: "mrg_fixture" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("the extension's connect route", () => {
  it("mints a token for the signed-in reader", async () => {
    const response = await connect();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ token: "mrg_fixture" });
    expect(convex.setAuth).toHaveBeenCalledWith("session-jwt");
    expect(convex.action).toHaveBeenCalledWith(expect.anything(), {
      name: "Chrome extension",
      reading: true,
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("asks for a sign-in instead of minting anything", async () => {
    auth.getToken.mockResolvedValue(undefined);
    const response = await connect();
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(convex.action).not.toHaveBeenCalled();
  });

  it("refuses a request that could come from a web page", async () => {
    const response = await POST(new Request(URL, { method: "POST" }));
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(auth.getToken).not.toHaveBeenCalled();
  });

  it("allows chrome-extension origin with the connect header", async () => {
    const response = await connect({
      origin: "chrome-extension://abcdefghijklmnop",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("passes a token limit through in words the reader can act on", async () => {
    convex.action.mockRejectedValue(
      new ConvexError("You can have up to 10 tokens. Revoke one first."),
    );
    const response = await connect();
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      code: "failed",
      error: "You can have up to 10 tokens. Revoke one first.",
    });
  });

  it("says when the backend is unavailable or refuses", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
    const unavailable = await connect();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Cache-Control")).toBe("no-store");
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://fixture.convex.cloud");
    convex.action.mockRejectedValue(new Error("limit"));
    const failed = await connect();
    expect(failed.status).toBe(409);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
  });
});
