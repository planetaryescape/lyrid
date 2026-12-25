const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export const IOS_AUTH_CALLBACK = "lyrid://auth-callback";

export interface IosHandoffParams {
  state: string;
  challenge: string;
}

export type IosHandoffIssueResult =
  | { ok: true; code: string }
  | { ok: false; kind: "refused" | "disabled" | "failed" };

export type IosHandoffAvailability = "enabled" | "disabled" | "unknown";

export function parseIosHandoffParams(search: string): IosHandoffParams | null {
  const params = new URLSearchParams(search);
  const state = params.get("state") ?? "";
  const challenge = params.get("challenge") ?? "";
  if (!STATE_PATTERN.test(state) || !CHALLENGE_PATTERN.test(challenge)) {
    return null;
  }
  return { state, challenge };
}

export function buildIosCallbackUrl(code: string, state: string): string {
  const query = new URLSearchParams({ code, state });
  return `${IOS_AUTH_CALLBACK}?${query.toString()}`;
}

export async function checkIosHandoffCapabilities(
  fetchImpl: typeof fetch = fetch,
): Promise<IosHandoffAvailability> {
  try {
    const response = await fetchImpl("/api/auth/ios-handoff/capabilities", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) return "unknown";
    const payload: unknown = await response.json();
    if (
      payload &&
      typeof payload === "object" &&
      "browserPasskeySignIn" in payload &&
      typeof payload.browserPasskeySignIn === "boolean"
    ) {
      return payload.browserPasskeySignIn ? "enabled" : "disabled";
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

export async function issueIosHandoffCode(
  challenge: string,
  fetchImpl: typeof fetch = fetch,
): Promise<IosHandoffIssueResult> {
  try {
    const response = await fetchImpl("/api/auth/ios-handoff/issue", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challenge }),
    });
    if (response.status === 403) {
      const payload: unknown = await response.json().catch(() => null);
      if (
        payload &&
        typeof payload === "object" &&
        "code" in payload &&
        payload.code === "HANDOFF_DISABLED"
      ) {
        return { ok: false, kind: "disabled" };
      }
      return { ok: false, kind: "refused" };
    }
    if (!response.ok) {
      return { ok: false, kind: "failed" };
    }
    const payload: unknown = await response.json();
    if (
      payload &&
      typeof payload === "object" &&
      "code" in payload &&
      typeof payload.code === "string" &&
      CODE_PATTERN.test(payload.code)
    ) {
      return { ok: true, code: payload.code };
    }
    return { ok: false, kind: "failed" };
  } catch {
    return { ok: false, kind: "failed" };
  }
}
