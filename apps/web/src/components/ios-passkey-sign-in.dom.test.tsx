// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const passkeySignIn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signIn: {
      passkey: passkeySignIn,
    },
  },
}));

import { IosPasskeySignIn } from "./ios-passkey-sign-in";

const VALID_STATE = "state_value_1234567890";
const VALID_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const VALID_CODE = "code_value_12345678901234567890123456789012";

describe("IosPasskeySignIn", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    passkeySignIn.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows an error for missing or invalid handoff parameters", () => {
    act(() => {
      root.render(
        <IosPasskeySignIn
          search="?state=bad"
          origin="https://read.example.org"
        />,
      );
    });
    expect(container.textContent).toContain(
      "This sign-in request isn't valid.",
    );
    expect(container.querySelector("button")).toBeNull();
  });

  it("requires an explicit tap with warning copy and redirects to lyrid://auth-callback", async () => {
    passkeySignIn.mockResolvedValue({ data: { session: {} }, error: null });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ code: VALID_CODE }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const redirected = vi.fn();

    act(() => {
      root.render(
        <IosPasskeySignIn
          search={`?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`}
          origin="https://read.example.org"
          onRedirect={redirected}
          initialAvailability="enabled"
        />,
      );
    });

    // Does not auto-trigger passkey sign-in on mount.
    expect(passkeySignIn).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Only continue if you just started signing in from the Lyrid app.",
    );

    const button = container.querySelector("button");
    expect(button?.textContent).toContain("Continue with a passkey");

    await act(async () => {
      button?.click();
    });

    expect(passkeySignIn).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/ios-handoff/issue",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ challenge: VALID_CHALLENGE }),
      }),
    );
    expect(redirected).toHaveBeenCalledWith(
      `lyrid://auth-callback?code=${VALID_CODE}&state=${VALID_STATE}`,
    );
  });

  it("shows unavailable state when server disables browser passkey handoff", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ browserPasskeySignIn: false }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(
        <IosPasskeySignIn
          search={`?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`}
          origin="https://reader.bhekani.com"
        />,
      );
    });

    expect(container.textContent).toContain(
      "Browser passkey sign-in isn't available on this server.",
    );
    expect(container.querySelector("button")).toBeNull();
    expect(passkeySignIn).not.toHaveBeenCalled();
  });

  it("explains when the signed-in account is refused reader access", async () => {
    passkeySignIn.mockResolvedValue({ data: { session: {} }, error: null });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ code: "READER_REFUSED" }), {
          status: 403,
        }),
      ),
    );
    const redirected = vi.fn();

    act(() => {
      root.render(
        <IosPasskeySignIn
          search={`?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`}
          origin="https://read.example.org"
          onRedirect={redirected}
          initialAvailability="enabled"
        />,
      );
    });

    await act(async () => {
      container.querySelector("button")?.click();
    });

    expect(redirected).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "This account can't open this reader.",
    );
  });

  it("shows server and network failures while keeping user cancellations quiet", async () => {
    const redirected = vi.fn();
    act(() => {
      root.render(
        <IosPasskeySignIn
          search={`?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`}
          origin="https://read.example.org"
          onRedirect={redirected}
          initialAvailability="enabled"
        />,
      );
    });

    passkeySignIn.mockResolvedValueOnce({
      data: null,
      error: {
        code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
        message: "The operation either timed out or was not allowed.",
      },
    });
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();

    passkeySignIn.mockResolvedValueOnce({
      data: null,
      error: { code: "ERROR_CEREMONY_ABORTED", message: "aborted" },
    });
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();

    passkeySignIn.mockResolvedValueOnce({
      data: null,
      error: { code: "AUTH_CANCELLED", message: "network failure" },
    });
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.textContent).toContain("Passkey sign-in didn't finish.");

    passkeySignIn.mockResolvedValueOnce({
      data: null,
      error: { code: "PASSKEY_NOT_FOUND", message: "not found" },
    });
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.textContent).toContain("Passkey sign-in didn't finish.");
    expect(redirected).not.toHaveBeenCalled();
  });
});
