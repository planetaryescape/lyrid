import { abortable } from "./abortable";
import { getToken } from "./auth-server";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function readBodyWithinByteLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export async function proxyReaderRequest(request: Request, path: string) {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    return new Response("Invalid origin", { status: 403, headers: NO_STORE });
  }
  const origin = request.headers.get("origin");
  if (origin) {
    if (origin !== new URL(request.url).origin) {
      return new Response("Invalid origin", { status: 403, headers: NO_STORE });
    }
  } else if (
    !SAFE_METHODS.has(request.method.toUpperCase()) &&
    fetchSite !== "same-origin"
  ) {
    return new Response("Invalid origin", { status: 403, headers: NO_STORE });
  }
  const token = await abortable(getToken(), request.signal);
  if (!token) {
    return new Response("Sign in to your reader", {
      status: 401,
      headers: NO_STORE,
    });
  }
  request.signal.throwIfAborted();
  const maxBytes =
    path === "engagement"
      ? 32_000
      : path === "companion/prepare"
        ? 1_000_000
        : 300_000;
  const body = await readBodyWithinByteLimit(request, maxBytes);
  if (body === null) {
    return new Response("Request too large", {
      status: 413,
      headers: NO_STORE,
    });
  }
  const site =
    process.env.NEXT_PUBLIC_CONVEX_SITE_URL ??
    process.env.NEXT_PUBLIC_CONVEX_URL?.replace(/\.cloud$/, ".site");
  if (!site) {
    return new Response("Reader backend unavailable", {
      status: 503,
      headers: NO_STORE,
    });
  }
  const result = await fetch(`${site}/api/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body,
    signal: request.signal,
  });
  return new Response(result.body, {
    status: result.status,
    headers: {
      "Content-Type": result.headers.get("Content-Type") ?? "text/plain",
      "Cache-Control": "no-store",
      ...(result.headers.has("Server-Timing")
        ? { "Server-Timing": result.headers.get("Server-Timing") ?? "" }
        : {}),
      ...(result.headers.has("X-Companion-Model")
        ? { "X-Companion-Model": result.headers.get("X-Companion-Model") ?? "" }
        : {}),
    },
  });
}
