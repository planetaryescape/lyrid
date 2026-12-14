import { z } from "zod";
import { publicImageUrl } from "./articleImages";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export const offlineImageRequest = z.object({
  articleId: z.string().min(1).max(64),
  url: z.string().min(1).max(8192),
});

const refused = (status: number) => new Response(null, { status });

async function readImage(
  response: Response,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES)
    return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const image = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    image.set(chunk, at);
    at += chunk.byteLength;
  }
  return image;
}

export async function fetchPublisherImage(
  source: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  ]);
  let url = publicImageUrl(source);
  for (let hop = 0; url && hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetcher(url, {
      headers: { "User-Agent": "Marginalia/1.0", Accept: "image/*" },
      redirect: "manual",
      signal: deadline,
    });
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      url = location ? publicImageUrl(new URL(location, url).href) : null;
      continue;
    }
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !type.toLowerCase().startsWith("image/")) {
      await response.body?.cancel();
      return refused(
        response.status >= 500 || response.status === 429 ? 502 : 404,
      );
    }
    const image = await readImage(response);
    if (!image) return refused(413);
    return new Response(image, {
      headers: {
        "Content-Type": type,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  }
  return refused(404);
}
