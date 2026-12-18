export const largeAssets = new Map([
  ["/phonon/0.8.1-en/model.q8.gguf", 3],
  ["/offline-answers/0.20.1/litertlm_wasm_asyncify_internal.wasm", 2],
  ["/offline-answers/0.20.1/litertlm_wasm_compat_asyncify_internal.wasm", 2],
]);

export function partPaths(path: string, count: number) {
  return Array.from({ length: count }, (_, index) => `${path}.part${index}`);
}

export async function serveLargeAsset(
  request: Request,
  assets: { fetch(request: Request): Promise<Response> | Response },
) {
  const url = new URL(request.url);
  const count = largeAssets.get(url.pathname);
  if (!count || !["GET", "HEAD"].includes(request.method)) return;
  const parts = await Promise.all(
    partPaths(url.pathname, count).map((path) =>
      assets.fetch(new Request(new URL(path, url), { method: request.method })),
    ),
  );
  if (parts.some((part) => part.status !== 200)) {
    return new Response(null, { status: 502 });
  }
  const headers = {
    "Content-Type": url.pathname.endsWith(".wasm")
      ? "application/wasm"
      : "application/octet-stream",
    "Cache-Control": "public, max-age=31536000, immutable",
  };
  if (request.method === "HEAD") return new Response(null, { headers });
  let current: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        if (!current) {
          const part = parts.shift();
          if (!part) return controller.close();
          if (!part.body) throw new Error("Empty asset part");
          current = part.body.getReader();
        }
        const chunk = await current.read();
        if (!chunk.done) return controller.enqueue(chunk.value);
        current = undefined;
      }
    },
    async cancel() {
      await current?.cancel();
      await Promise.all(parts.map((part) => part.body?.cancel()));
    },
  });
  return new Response(stream, { headers });
}
