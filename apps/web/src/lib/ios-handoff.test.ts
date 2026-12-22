import { describe, expect, it, vi } from "vitest";
import {
  buildIosCallbackUrl,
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

  it("issues a handoff code and distinguishes refused from failed responses", async () => {
    const okFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ code: VALID_CODE }), { status: 200 }),
      );
    expect(await issueIosHandoffCode(VALID_CHALLENGE, okFetch)).toEqual({
      ok: true,
      code: VALID_CODE,
    });

    const refusedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("refused", { status: 403 }));
    expect(await issueIosHandoffCode(VALID_CHALLENGE, refusedFetch)).toEqual({
      ok: false,
      kind: "refused",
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
