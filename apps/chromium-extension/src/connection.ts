type TokenResult =
  | { kind: "token"; token: string }
  | { kind: "signed-out" }
  | { kind: "failed"; message: string };

export async function token(origin: string): Promise<TokenResult> {
  try {
    const response = await fetch(`${origin}/api/reader/extension-token`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
      headers: { "x-marginalia-extension": "connect" },
      credentials: "include",
    });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404 || response.status === 405) {
      return {
        kind: "failed",
        message: `Check the address. If ${origin} is your Lyrid reader, update its web app to support extension sign-in.`,
      };
    }
    if (!response.ok) {
      const failed: unknown = await response.json().catch(() => null);
      return {
        kind: "failed",
        message:
          typeof failed === "object" &&
          failed !== null &&
          "error" in failed &&
          typeof failed.error === "string"
            ? failed.error
            : "Couldn't reach your reader. Check the address and try again.",
      };
    }
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "token" in body &&
      typeof body.token === "string" &&
      /^mrg_[A-Za-z0-9_-]+$/.test(body.token)
    )
      return { kind: "token", token: body.token };
    return { kind: "failed", message: "The reader sent an unexpected reply." };
  } catch {
    return {
      kind: "failed",
      message: "Couldn't reach your reader. Check the address and try again.",
    };
  }
}

export async function revoke(origin: string, value: string) {
  await fetch(`${origin}/api/v1/token`, {
    method: "DELETE",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${value}` },
  }).catch(() => {});
}
