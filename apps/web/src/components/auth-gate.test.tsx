import { type FunctionReference, getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthGate } from "./auth-gate";

const state = vi.hoisted(() => ({
  pathname: "/",
  loading: false,
  authenticated: false,
  reader: undefined as
    | { isOwner: boolean; email: string; name: string }
    | null
    | undefined,
}));
vi.mock("convex/react", () => ({
  useConvexConnectionState: () => ({
    isWebSocketConnected: false,
    hasEverConnected: false,
    connectionCount: 0,
    connectionRetries: 4,
  }),
  useConvexAuth: () => ({
    isAuthenticated: state.authenticated,
    isLoading: state.loading,
  }),
  useQuery: (reference: FunctionReference<"query">) => {
    switch (getFunctionName(reference)) {
      case "auth:currentReader":
        return state.reader;
      case "ownerSetup:availability":
        return { claimed: true, signUpsOpen: true };
      case "ownerSetup:status":
        return { step: "available" };
      default:
        return undefined;
    }
  },
  useMutation: () => vi.fn(),
}));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));
vi.mock("@/lib/reader-settings", () => ({
  useReaderSettings: () => ({ settings: { theme: "ink" } }),
}));
vi.mock("@/lib/use-reader-theme", () => ({ useReaderTheme: vi.fn() }));

afterEach(() => {
  state.pathname = "/";
  state.loading = false;
  state.authenticated = false;
  state.reader = undefined;
});

describe("reader gate", () => {
  it.each(["/privacy", "/terms", "/help/deep-study"])(
    "shows %s without signing in or waiting for authentication",
    (pathname) => {
      state.pathname = pathname;
      state.loading = true;
      expect(renderToStaticMarkup(<AuthGate>public notice</AuthGate>)).toBe(
        "public notice",
      );
    },
  );

  it.each([
    "/",
    "/library",
    "/account",
    "/privacy/other",
    "/terms/other",
    "/help/deep-study/other",
  ])("keeps %s protected", (pathname) => {
    state.pathname = pathname;
    const html = renderToStaticMarkup(<AuthGate>private library</AuthGate>);
    expect(html).not.toContain("private library");
    expect(html).toContain("Create an account");
  });

  it("links the notices from the sign-in footer", () => {
    const html = renderToStaticMarkup(<AuthGate>desk</AuthGate>);
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('aria-label="Legal"');
  });

  it("lets readers in", () => {
    state.authenticated = true;
    state.reader = { isOwner: false, email: "r@example.com", name: "R" };
    expect(renderToStaticMarkup(<AuthGate>desk</AuthGate>)).toBe("desk");
  });

  it("explains why a disabled or unknown account can't enter", () => {
    state.authenticated = true;
    state.reader = null;
    const html = renderToStaticMarkup(<AuthGate>desk</AuthGate>);
    expect(html).not.toContain("desk");
    expect(html).toContain("No access right now");
    expect(html).toContain("Sign out");
  });
});
