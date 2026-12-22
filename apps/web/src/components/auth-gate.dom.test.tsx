// @vitest-environment happy-dom

import { type FunctionReference, getFunctionName } from "convex/server";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStartupReporter,
  type StartupStall,
} from "@/lib/startup-diagnostics";
import { rememberTitle } from "@/lib/title-handoff";
import {
  ALREADY_SIGNED_IN,
  AuthGate,
  reloadOnce,
  takeFragmentTokens,
} from "./auth-gate";
import {
  SLOW_MS,
  StartupReporterProvider,
  UNAVAILABLE_MS,
} from "./startup-wait";

const state = vi.hoisted(() => ({
  authenticated: false,
  loading: false,
  reader: undefined as { isOwner: boolean } | null | undefined,
  ownerStatus: { step: "available" } as { step: string } | undefined,
  queries: vi.fn(),
  mutate: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
const signUp = vi.hoisted(() => vi.fn());
const signIn = vi.hoisted(() => vi.fn());
const passkeySignIn = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => location.pathname }));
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
  useQuery: (reference: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(reference);
    state.queries(name, args);
    if (name === "auth:currentReader") return state.reader;
    if (name === "ownerSetup:availability") return { claimed: true };
    if (name === "ownerSetup:status") return state.ownerStatus;
    if (
      name === "readingPages:overview" &&
      (!state.authenticated || !state.reader)
    )
      throw new Error(
        "Protected overview started without reader authorization",
      );
    return undefined;
  },
  useMutation: () => state.mutate,
}));
vi.mock("sonner", () => ({ toast }));
const session = vi.hoisted(() => ({ data: null as object | null }));
const refetchSession = vi.hoisted(() => vi.fn(async () => {}));
const rearm = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signUp: { email: signUp },
    signIn: { email: signIn, passkey: passkeySignIn },
    useSession: () => ({ data: session.data, refetch: refetchSession }),
  },
}));
vi.mock("@/lib/auth-retry", () => ({ rearmAuth: rearm }));
vi.mock("@/lib/reader-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reader-settings")>();
  return {
    ...actual,
    useReaderSettings: () => ({
      settings: { ...actual.DEFAULT_SETTINGS, theme: "ink" },
    }),
  };
});
vi.mock("@/lib/use-reader-theme", () => ({ useReaderTheme: vi.fn() }));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  state.authenticated = false;
  state.loading = false;
  state.reader = undefined;
  state.ownerStatus = { step: "available" };
  session.data = null;
  history.replaceState(null, "", "/");
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("one-time tokens in the URL", () => {
  it.each([
    ["setup", "Create my owner account"],
    ["invite", "Create my account"],
  ])("retains %s registration during development effect replay", async (kind, label) => {
    history.replaceState(null, "", `/#${kind}=test-registration-token`);
    await act(async () =>
      root.render(
        <StrictMode>
          <AuthGate>Private content</AuthGate>
        </StrictMode>,
      ),
    );
    expect(location.hash).toBe("");
    expect(document.body.textContent).toContain(label);
    expect(document.body.textContent).not.toContain("Private content");
  });
  it.each([
    "/privacy",
    "/terms",
    "/support",
    "/help/deep-study",
    "/shared/link-token",
  ])("keeps %s public for authenticated disabled or unapproved accounts without page queries", async (pathname) => {
    state.authenticated = true;
    state.reader = null;
    history.replaceState(null, "", pathname);
    await act(async () =>
      root.render(<AuthGate>Public legal or help content</AuthGate>),
    );
    expect(document.body.textContent).toBe("Public legal or help content");
    expect(
      state.queries.mock.calls.filter(([name]) =>
        name.startsWith("readingPages:"),
      ),
    ).toEqual([]);
    expect(state.mutate).not.toHaveBeenCalled();
  });
  it("asks a visitor to sign in before they add a shared article", async () => {
    history.replaceState(null, "", "/shared/link-token/add");
    await act(async () => root.render(<AuthGate>Add this article</AuthGate>));
    expect(document.body.textContent).not.toContain("Add this article");
  });
  it("keeps the reader-shaped loading state without mounting private content before authorization", async () => {
    state.authenticated = true;
    history.replaceState(null, "", "/read/private-article");
    rememberTitle("private-article", "Previously seen private title");
    await act(async () =>
      root.render(<AuthGate>Private article text</AuthGate>),
    );
    expect(document.querySelector("article")).not.toBeNull();
    expect(
      document.querySelector('[data-testid="reader-body-skeleton"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("Opening your reader");
    expect(document.body.textContent).not.toContain("Private article text");
    expect(document.body.textContent).not.toContain(
      "Previously seen private title",
    );
    state.reader = { isOwner: true };
    await act(async () =>
      root.render(<AuthGate>Private article text</AuthGate>),
    );
    expect(document.body.textContent).toBe("Private article text");
    expect(
      state.queries.mock.calls.some(
        ([name, args]) => name === "readingPages:overview" && args !== "skip",
      ),
    ).toBe(true);
  });
  it("takes both tokens and keeps the path and query", () => {
    history.replaceState(null, "", "/library?view=all#invite=abc&setup=def");
    expect(takeFragmentTokens(window)).toEqual({
      invite: "abc",
      setup: "def",
    });
    expect(location.pathname + location.search + location.hash).toBe(
      "/library?view=all",
    );
  });

  it("leaves other fragments alone", () => {
    history.replaceState(null, "", "/notes#section-2");
    expect(takeFragmentTokens(window)).toEqual({ invite: "", setup: "" });
    expect(location.hash).toBe("#section-2");
  });

  it("strips an invite while signed in, says so, and never uses it", async () => {
    state.authenticated = true;
    state.reader = { isOwner: false };
    history.replaceState(null, "", "/saved?x=1#invite=secret-invite");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    expect(location.href).not.toContain("secret-invite");
    expect(location.pathname + location.search).toBe("/saved?x=1");
    expect(document.body.textContent).toBe("desk");
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(ALREADY_SIGNED_IN);
    expect(signUp).not.toHaveBeenCalled();
  });

  it("strips a setup link while signed in without a notice", async () => {
    state.authenticated = true;
    state.reader = { isOwner: true };
    history.replaceState(null, "", "/#setup=secret-setup");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    expect(location.href).not.toContain("secret-setup");
    expect(toast).not.toHaveBeenCalled();
  });

  it("strips an invite when signed out and opens the sign-up form with it", async () => {
    history.replaceState(null, "", "/#invite=secret-invite");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    expect(location.href).not.toContain("secret-invite");
    expect(document.body.textContent).toContain("Set up your reader");
    expect(document.body.textContent).not.toContain("Use another server");
    expect(document.querySelector('input[name="name"]')).not.toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("sign-in focus transitions", () => {
  it.each([
    "setup",
    "invite",
    null,
  ])("names the right service after a %s network failure", async (kind) => {
    if (kind) history.replaceState(null, "", `/#${kind}=fixture-token`);
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    if (!kind) await activate("Use email and password");
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    );
    const form = document.querySelector("form");
    if (!password || !form) throw new Error("Authentication form missing");
    password.value = "a longer fixture password";
    (kind ? signUp : signIn).mockRejectedValueOnce(
      new Error("private transport detail"),
    );
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      `Couldn't reach the ${kind ? "registration" : "sign-in"} service. Check your connection and try again.`,
    );
    expect(document.body.textContent).not.toContain("private transport detail");
  });

  it("explains the password minimum and toggles visibility without losing the password", async () => {
    history.replaceState(null, "", "/#setup=fixture-token");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    );
    if (!password) throw new Error("Password field missing");
    const hintId = password.getAttribute("aria-describedby");
    expect(hintId && document.getElementById(hintId)?.textContent).toBe(
      "Use at least 12 characters.",
    );
    expect(password.autocomplete).toBe("new-password");
    password.value = "fixture password";
    const toggle = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Show password"]',
    );
    if (!toggle) throw new Error("Password visibility control missing");
    await act(async () => toggle.click());
    expect(password.type).toBe("text");
    expect(password.value).toBe("fixture password");
    await act(async () => toggle.click());
    expect(password.type).toBe("password");
  });

  it("shows field-linked feedback through normal registration form submission", async () => {
    history.replaceState(null, "", "/#setup=fixture-token");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    const email = document.querySelector<HTMLInputElement>(
      'input[name="email"]',
    );
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    );
    const form = document.querySelector("form");
    if (!email || !password || !form)
      throw new Error("Registration form missing");
    const name = document.querySelector<HTMLInputElement>('input[name="name"]');
    if (!name) throw new Error("Owner name field missing");
    name.value = "Reader owner";
    email.value = "review@example.invalid";
    password.value = "short-demo";
    await act(async () => form.requestSubmit());
    expect(password.getAttribute("aria-invalid")).toBe("true");
    const error = document.querySelector('[role="alert"]');
    expect(error?.textContent).toBe("Use at least 12 characters.");
    expect(password.getAttribute("aria-describedby")).toBe(error?.id);
    expect(document.activeElement).toBe(password);
  });

  it("catches a short autofilled registration password and links the error to its field", async () => {
    history.replaceState(null, "", "/#setup=fixture-token");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    );
    const form = document.querySelector("form");
    if (!password || !form) throw new Error("Registration form missing");
    password.value = "short";
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(password.getAttribute("aria-invalid")).toBe("true");
    const error = document.querySelector('[role="alert"]');
    expect(error?.textContent).toBe("Use at least 12 characters.");
    expect(
      [...document.querySelectorAll("p")].filter(
        (paragraph) => paragraph.textContent === "Use at least 12 characters.",
      ),
    ).toHaveLength(1);
    expect(password.getAttribute("aria-describedby")).toBe(error?.id);
    for (const id of password.getAttribute("aria-describedby")?.split(" ") ??
      [])
      expect(document.getElementById(id)).not.toBeNull();
    expect(document.activeElement).toBe(password);
    expect(form.getAttribute("aria-busy")).toBe("false");
    await act(async () => {
      password.value = "a longer fixture password";
      password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(password.hasAttribute("aria-invalid")).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    const hintId = password.getAttribute("aria-describedby");
    expect(hintId && document.getElementById(hintId)?.textContent).toBe(
      "Use at least 12 characters.",
    );
  });

  function button(label: string) {
    const control = [...document.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
    expect(control).toBeDefined();
    return control!;
  }

  async function activate(label: string) {
    const control = button(label);
    control.focus();
    await act(async () => control.click());
  }

  it("opens only the chosen server and keeps the current sign-in on this page", async () => {
    history.replaceState(null, "", "/read/private?note=mine#page");
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    await activate("Use email and password");
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    )!;
    password.value = "unsubmitted";
    await activate("Use another server");
    const field = document.querySelector<HTMLInputElement>("dialog input")!;
    expect(document.activeElement).toBe(field);
    const enter = async (value: string) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field, value);
      await act(async () => {
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await enter("https://new.example.org/#invite=hidden");
    await activate("Open reader");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("dialog a")).toBeNull();
    await enter("read.example.org:8443");
    const to = document.querySelector<HTMLAnchorElement>("dialog a")!;
    expect(to.href).toBe("https://read.example.org:8443/");
    expect(to.rel).toContain("noreferrer");
    expect(to.target).not.toBe("_blank");
    await activate("Cancel");
    expect(password.value).toBe("unsubmitted");
    expect(signIn).not.toHaveBeenCalled();
    expect(passkeySignIn).not.toHaveBeenCalled();
  });

  it("does not steal focus on initial load", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    expect(document.activeElement).toBe(outside);
  });

  it("focuses Email when opening password sign-in and the passkey control when returning", async () => {
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    await activate("Use email and password");
    expect(document.activeElement).toBe(
      document.querySelector('input[name="email"]'),
    );
    await activate("Use a passkey instead");
    expect(document.activeElement).toBe(button("Continue with a passkey"));
    expect(signIn).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])("focuses the access request and returns to the previous sign-in mode (password: %s)", async (password) => {
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    if (password) await activate("Use email and password");
    await activate("Request access");
    expect(document.activeElement).toBe(
      document.querySelector('input[name="email"]'),
    );
    await activate("Back to sign in");
    expect(document.activeElement).toBe(
      password
        ? document.querySelector('input[name="email"]')
        : button("Continue with a passkey"),
    );
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["invite", "name"],
    ["setup", "name"],
  ])("focuses the first field for a %s link", async (token, field) => {
    history.replaceState(null, "", `/#${token}=fixture-token`);
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    expect(document.activeElement).toBe(
      document.querySelector(`input[name="${field}"]`),
    );
    expect(signUp).not.toHaveBeenCalled();
  });

  it("focuses the second-factor field and refocuses it when switching code types", async () => {
    signIn.mockResolvedValueOnce({ data: { twoFactorRedirect: true } });
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    await activate("Use email and password");
    await act(async () =>
      document
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(document.activeElement).toBe(
      document.querySelector('input[name="code"]'),
    );
    await activate("Use a recovery code");
    expect(document.activeElement).toBe(
      document.querySelector('input[name="code"]'),
    );
    expect(document.activeElement?.getAttribute("inputmode")).toBe("text");
    await activate("Use an authenticator code");
    expect(document.activeElement).toBe(
      document.querySelector('input[name="code"]'),
    );
    expect(document.activeElement?.getAttribute("inputmode")).toBe("numeric");
  });

  it("does not move focus away from a field on a sign-in error", async () => {
    signIn.mockResolvedValueOnce({ error: { message: "Fixture rejection" } });
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    await activate("Use email and password");
    const password = document.querySelector<HTMLInputElement>(
      'input[name="password"]',
    )!;
    password.focus();
    await act(async () =>
      document
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't sign in",
    );
    expect(document.activeElement).toBe(password);
  });

  it.each([
    "password",
    "passkey",
  ])("does not switch modes during pending %s sign-in", async (mode) => {
    let finish!: (result: { error: { message: string } }) => void;
    const pending = new Promise<{ error: { message: string } }>((resolve) => {
      finish = resolve;
    });
    const password = mode === "password";
    (password ? signIn : passkeySignIn).mockReturnValueOnce(pending);
    await act(async () => root.render(<AuthGate>desk</AuthGate>));
    if (password) {
      await activate("Use email and password");
      await act(async () =>
        document
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
      );
    } else await activate("Continue with a passkey");
    const toggle = button(
      password ? "Use a passkey instead" : "Use email and password",
    );
    expect(toggle.disabled).toBe(true);
    const requestAccess = button("Request access");
    expect(requestAccess.disabled).toBe(true);
    expect(button("Use another server").disabled).toBe(true);
    await act(async () => requestAccess.click());
    expect(document.querySelector("h1")?.textContent).toBe("Your reading desk");
    await act(async () => toggle.click());
    expect(Boolean(document.querySelector("form"))).toBe(password);
    await act(async () => finish({ error: { message: "Fixture rejection" } }));
    expect(toggle.disabled).toBe(false);
    expect(requestAccess.disabled).toBe(false);
    await activate(toggle.textContent!);
    expect(document.activeElement).toBe(
      password
        ? button("Continue with a passkey")
        : document.querySelector('input[name="email"]'),
    );
  });
});

describe("access-request drafts", () => {
  const draft = {
    email: "qa@example.invalid",
    name: "QA fixture",
    note: "Browser-only draft. Do not submit.",
  };

  async function renderAt(pathname: string) {
    history.replaceState(null, "", pathname);
    await act(async () => root.render(<AuthGate>Page content</AuthGate>));
  }

  async function activate(label: string) {
    const button = [...document.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    )!;
    await act(async () => button.click());
  }

  async function startDraft() {
    await renderAt("/");
    await activate("Request access");
    await fillDraft(draft);
  }

  async function fillDraft(values: typeof draft) {
    for (const [name, value] of Object.entries(values)) {
      const input = document.querySelector<
        HTMLInputElement | HTMLTextAreaElement
      >(`[name="${name}"]`)!;
      await act(async () => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
  }

  function expectDraft(expected = draft) {
    expect(document.querySelector("h1")?.textContent).toBe("Request access");
    for (const [name, value] of Object.entries(expected))
      expect(
        document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          `[name="${name}"]`,
        )?.value,
      ).toBe(value);
  }

  async function submit() {
    await act(async () =>
      document
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
  }

  it.each([
    "/privacy",
    "/terms",
    "/support",
  ])("returns from %s to the filled request form without submitting", async (pathname) => {
    await startDraft();
    await renderAt(pathname);
    expect(document.body.textContent).toBe("Page content");
    await renderAt("/");
    expectDraft();
    expect(document.activeElement).toBe(
      document.querySelector('input[name="email"]'),
    );
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("keeps the draft across a background auth check", async () => {
    await startDraft();
    state.loading = true;
    await renderAt("/");
    expect(document.body.textContent).toContain("Opening your reader");
    state.loading = false;
    await renderAt("/");
    expectDraft();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it("clears a draft when explicitly returning to sign-in", async () => {
    await startDraft();
    await activate("Back to sign in");
    await renderAt("/privacy");
    await renderAt("/");
    expect(document.querySelector("h1")?.textContent).toBe("Your reading desk");
    await activate("Request access");
    for (const input of document.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >("input,textarea"))
      expect(input.value).toBe("");
  });

  it("clears a submitted draft only after success", async () => {
    state.mutate.mockResolvedValueOnce({ message: "Fixture request accepted" });
    await startDraft();
    await submit();
    expect(document.body.textContent).toContain("Fixture request accepted");
    expect(state.mutate).toHaveBeenCalledWith(draft);
    await renderAt("/terms");
    await renderAt("/");
    expect(document.querySelector("h1")?.textContent).toBe("Your reading desk");
  });

  it("keeps an unsuccessful draft through legal navigation without retrying it", async () => {
    state.mutate.mockRejectedValueOnce(new Error("Fixture rejection"));
    await startDraft();
    await submit();
    expect(document.body.textContent).toContain("Couldn't send your request");
    await renderAt("/privacy");
    await renderAt("/");
    expectDraft();
    expect(state.mutate).toHaveBeenCalledTimes(1);
  });

  it.each([
    "sign-in",
    "auth check",
  ])("does not clear a newer draft after %s when an older submission succeeds", async (transition) => {
    let finish!: (result: { message: string }) => void;
    state.mutate.mockReturnValueOnce(
      new Promise<{ message: string }>((resolve) => {
        finish = resolve;
      }),
    );
    await startDraft();
    await submit();
    if (transition === "sign-in") {
      await activate("Back to sign in");
      await activate("Request access");
    } else {
      state.loading = true;
      await renderAt("/");
      state.loading = false;
      await renderAt("/");
    }
    // A new attempt may even contain exactly the same words as the old one.
    const nextDraft = {
      ...draft,
      note: transition === "sign-in" ? draft.note : "A newer unsent note",
    };
    await fillDraft(nextDraft);
    await act(async () =>
      finish({ message: "The older request was accepted" }),
    );
    await renderAt("/privacy");
    await renderAt("/");
    expectDraft(nextDraft);
    expect(state.mutate).toHaveBeenCalledTimes(1);
  });

  it("clears the draft when the reader authenticates", async () => {
    await startDraft();
    state.authenticated = true;
    state.reader = { isOwner: true };
    await renderAt("/");
    state.authenticated = false;
    state.reader = undefined;
    await renderAt("/");
    expect(document.querySelector("h1")?.textContent).toBe("Your reading desk");
  });

  it("does not restore the draft after a new page load", async () => {
    await startDraft();
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("root")!);
    await renderAt("/");
    expect(document.querySelector("h1")?.textContent).toBe("Your reading desk");
  });
});

describe("a lost token is not a sign-out", () => {
  it("offers to reconnect, not to sign in, while a session exists", async () => {
    session.data = { session: { id: "s" } };
    await act(async () => root.render(<AuthGate>reading</AuthGate>));
    expect(document.body.textContent).toContain("Reconnecting to your library");
    expect(document.body.textContent).not.toContain("Sign in");
    expect(
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent === "Try again",
      ),
    ).toBe(true);
  });

  it("retries once by itself after a moment", async () => {
    vi.useFakeTimers();
    session.data = { session: { id: "s" } };
    await act(async () => root.render(<AuthGate>reading</AuthGate>));
    await act(async () => vi.advanceTimersByTime(3_000));
    expect(rearm).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("still shows sign-in when there is no session", async () => {
    await act(async () => root.render(<AuthGate>reading</AuthGate>));
    expect(document.body.textContent).not.toContain("Reconnecting");
  });
});

describe("reloading a refused connection", () => {
  it("reloads once, then not again within a minute", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const reload = vi.fn();
    expect(reloadOnce(storage, reload, 1_000_000)).toBe(true);
    expect(reloadOnce(storage, reload, 1_030_000)).toBe(false);
    expect(reloadOnce(storage, reload, 1_070_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

describe("a start that never finishes", () => {
  let stalls: StartupStall[];
  let report: (stall: StartupStall) => boolean;
  beforeEach(() => {
    vi.useFakeTimers();
    stalls = [];
    report = createStartupReporter((_, stall) => void stalls.push(stall));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const renderGate = () =>
    act(async () =>
      root.render(
        <StartupReporterProvider value={report}>
          <AuthGate>Private library</AuthGate>
        </StartupReporterProvider>,
      ),
    );
  const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
  const text = () => document.body.textContent ?? "";

  it("keeps a legitimate wait as loading until the bound", async () => {
    state.loading = true;
    await renderGate();
    expect(text()).toContain("Opening your reader");
    expect(button("Try again")).toBeUndefined();
    await wait(SLOW_MS);
    expect(text()).toContain("Opening your reader");
    expect(button("Try again")).toBeDefined();
    await wait(UNAVAILABLE_MS - SLOW_MS - 1);
    expect(text()).toContain("Opening your reader");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(stalls).toEqual([]);
  });

  it("replaces an endless wait with a generic unavailable screen and reports it privately once", async () => {
    state.loading = true;
    await renderGate();
    await wait(UNAVAILABLE_MS);
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("isn't available right now");
    expect(text()).not.toContain("Opening your reader");
    expect(text()).not.toContain("Private library");
    expect(text()).not.toMatch(
      /convex|quota|billing|usage|limit|deploy|websocket|retries|session/i,
    );
    expect(stalls).toEqual([
      {
        phase: "session",
        waitedMs: UNAVAILABLE_MS,
        connection: {
          isWebSocketConnected: false,
          hasEverConnected: false,
          connectionCount: 0,
          connectionRetries: 4,
        },
      },
    ]);
  });

  it("retries in place, bounds the wait again and does not report the same stall twice", async () => {
    state.loading = true;
    await renderGate();
    await wait(UNAVAILABLE_MS);
    await act(async () => button("Try again")?.click());
    expect(rearm).toHaveBeenCalledTimes(1);
    expect(refetchSession).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Opening your reader");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await wait(UNAVAILABLE_MS);
    expect(text()).toContain("isn't available right now");
    expect(stalls).toHaveLength(1);
  });

  it("opens the reader by itself once the library answers", async () => {
    state.loading = true;
    await renderGate();
    await wait(UNAVAILABLE_MS);
    expect(text()).toContain("isn't available right now");
    state.loading = false;
    state.authenticated = true;
    state.reader = { isOwner: false };
    await renderGate();
    expect(text()).toBe("Private library");
  });

  it("bounds the reader-shaped wait on reading routes without showing private titles", async () => {
    state.authenticated = true;
    history.replaceState(null, "", "/read/private-article");
    rememberTitle("private-article", "Previously seen private title");
    await renderGate();
    expect(
      document.querySelector('[data-testid="reader-body-skeleton"]'),
    ).not.toBeNull();
    await wait(UNAVAILABLE_MS);
    expect(
      document.querySelector('[data-testid="reader-body-skeleton"]'),
    ).toBeNull();
    expect(text()).toContain("isn't available right now");
    expect(text()).not.toContain("Previously seen private title");
    expect(stalls.map((stall) => stall.phase)).toEqual(["reader"]);
  });

  it("keeps one bound across the session and reader waits", async () => {
    state.loading = true;
    await renderGate();
    await wait(UNAVAILABLE_MS / 2);
    state.loading = false;
    state.authenticated = true;
    await renderGate();
    expect(text()).toContain("Opening your reader");
    await wait(UNAVAILABLE_MS / 2);
    expect(text()).toContain("isn't available right now");
    expect(stalls.map((stall) => stall.phase)).toEqual(["reader"]);
  });

  it("bounds the owner's setup check too", async () => {
    state.authenticated = true;
    state.reader = { isOwner: true };
    state.ownerStatus = undefined;
    await renderGate();
    expect(text()).toContain("Opening your reader");
    await wait(UNAVAILABLE_MS);
    expect(text()).toContain("isn't available right now");
    expect(text()).not.toContain("Private library");
    await act(async () => button("Try again")?.click());
    expect(rearm).toHaveBeenCalledTimes(1);
    state.ownerStatus = { step: "available" };
    await renderGate();
    expect(text()).toBe("Private library");
    expect(stalls.map((stall) => stall.phase)).toEqual(["onboarding"]);
  });
});

describe("opening the saved copy", () => {
  const saved = {
    readerId: "default_user",
    isOwner: true,
    email: "owner@example.com",
    lastVerifiedAt: 1,
  };
  const key = "marginalia:offline-session-v1";
  const gate = () =>
    act(async () => root.render(<AuthGate>Saved library</AuthGate>));

  beforeEach(() => {
    vi.useFakeTimers();
    const stored = new Map([[key, JSON.stringify(saved)]]);
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => stored.set(name, value),
      removeItem: (name: string) => stored.delete(name),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens at once without a connection", async () => {
    state.loading = true;
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await gate();
    expect(document.body.textContent).toContain("Saved library");
  });

  it("opens after a short wait when the network is up but nothing answers", async () => {
    state.loading = true;
    await gate();
    expect(document.body.textContent).not.toContain("Saved library");
    await act(async () => vi.advanceTimersByTime(6_000));
    expect(document.body.textContent).toContain("Saved library");
    rearm.mockClear();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(rearm).toHaveBeenCalled();
  });

  it("stays closed once the server says the reader is signed out", async () => {
    await gate();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(document.body.textContent).not.toContain("Saved library");
  });
});
