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

  it("signs in with a passkey, exchanges for a handoff code, and redirects to lyrid://auth-callback", async () => {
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
          autoStart={false}
        />,
      );
    });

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

  it("explains when the signed-in account is refused reader access", async () => {
    passkeySignIn.mockResolvedValue({ data: { session: {} }, error: null });
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("", { status: 403 })),
    );
    const redirected = vi.fn();

    act(() => {
      root.render(
        <IosPasskeySignIn
          search={`?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`}
          origin="https://read.example.org"
          onRedirect={redirected}
          autoStart={false}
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
});
