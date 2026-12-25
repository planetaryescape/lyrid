import { describe, expect, it, vi } from "vitest";
import {
  buildIosCallbackUrl,
  checkIosHandoffCapabilities,
  IOS_AUTH_CALLBACK,
  issueIosHandoffCode,
  parseIosHandoffParams,
} from "./ios-handoff";

const VALID_STATE = "state_value_1234567890";
const VALID_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const VALID_CODE = "code_value_12345678901234567890123456789012";

describe("ios-handoff helpers", () => {
  it("parses valid state and PKCE challenge parameters", () => {
    expect(
      parseIosHandoffParams(
        `?state=${VALID_STATE}&challenge=${VALID_CHALLENGE}`,
      ),
    ).toEqual({ state: VALID_STATE, challenge: VALID_CHALLENGE });
  });

  it("rejects missing, malformed, or short parameters", () => {
    expect(parseIosHandoffParams("")).toBeNull();
    expect(
      parseIosHandoffParams(`?state=short&challenge=${VALID_CHALLENGE}`),
    ).toBeNull();
    expect(
      parseIosHandoffParams(`?state=${VALID_STATE}&challenge=bad`),
    ).toBeNull();
    expect(
      parseIosHandoffParams(
        `?state=${VALID_STATE}!&challenge=${VALID_CHALLENGE}`,
      ),
    ).toBeNull();
  });

  it("always targets the fixed lyrid://auth-callback destination", () => {
    const url = buildIosCallbackUrl(VALID_CODE, VALID_STATE);
    expect(url.startsWith(`${IOS_AUTH_CALLBACK}?`)).toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("code")).toBe(VALID_CODE);
    expect(parsed.searchParams.get("state")).toBe(VALID_STATE);
  });

  it("checks capabilities and reports enabled, disabled, or unknown", async () => {
    const enabledFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ browserPasskeySignIn: true }), {
        status: 200,
      }),
    );
    expect(await checkIosHandoffCapabilities(enabledFetch)).toBe("enabled");

    const disabledFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ browserPasskeySignIn: false }), {
        status: 200,
      }),
    );
    expect(await checkIosHandoffCapabilities(disabledFetch)).toBe("disabled");

    const missingFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Not Found", { status: 404 }));
    expect(await checkIosHandoffCapabilities(missingFetch)).toBe("unknown");
  });

  it("issues a handoff code and distinguishes refused, disabled, and failed responses", async () => {
    const okFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ code: VALID_CODE }), { status: 200 }),
      );
    expect(await issueIosHandoffCode(VALID_CHALLENGE, okFetch)).toEqual({
      ok: true,
      code: VALID_CODE,
    });

    const refusedFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ code: "READER_REFUSED" }), {
        status: 403,
      }),
    );
    expect(await issueIosHandoffCode(VALID_CHALLENGE, refusedFetch)).toEqual({
      ok: false,
      kind: "refused",
    });

    const disabledFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ code: "HANDOFF_DISABLED" }), {
        status: 403,
      }),
    );
    expect(await issueIosHandoffCode(VALID_CHALLENGE, disabledFetch)).toEqual({
      ok: false,
      kind: "disabled",
    });

    const failedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("error", { status: 500 }));
    expect(await issueIosHandoffCode(VALID_CHALLENGE, failedFetch)).toEqual({
      ok: false,
      kind: "failed",
    });
  });
});
