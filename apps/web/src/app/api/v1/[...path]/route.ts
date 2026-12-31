export const maxDuration = 300;

const MAX_BODY_BYTES = 2_000_000;
const NO_STORE = { "Cache-Control": "no-store" } as const;

async function readBodyWithinByteLimit(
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

function backendSite() {
  return (
    process.env.NEXT_PUBLIC_CONVEX_SITE_URL ??
    process.env.NEXT_PUBLIC_CONVEX_URL?.replace(/\.cloud$/, ".site")
  );
}

async function forward(
  request: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const site = backendSite();
  if (!site) {
    return Response.json(
      { code: "unavailable", error: "Reader backend unavailable." },
      { status: 503, headers: NO_STORE },
    );
  }
  const path = (await ctx.params).path.map(encodeURIComponent).join("/");
  let body: string | undefined;
  if (request.method === "POST" || request.method === "PATCH") {
    const read = await readBodyWithinByteLimit(request, MAX_BODY_BYTES);
    if (read === null) {
      return Response.json(
        { code: "too_large", error: "This request is too large to send." },
        { status: 413, headers: NO_STORE },
      );
    }
    body = read;
  }
  const result = await fetch(
    `${site}/api/v1/${path}${new URL(request.url).search}`,
    {
      method: request.method,
      headers: {
        "Content-Type": "application/json",
        Authorization: request.headers.get("Authorization") ?? "",
      },
      body,
      signal: request.signal,
    },
  );
  const headers = new Headers({
    "Content-Type": result.headers.get("Content-Type") ?? "application/json",
    "Cache-Control": "no-store",
  });
  for (const name of ["Retry-After", "X-Companion-Model"]) {
    const value = result.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(result.body, { status: result.status, headers });
}

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const DELETE = forward;
