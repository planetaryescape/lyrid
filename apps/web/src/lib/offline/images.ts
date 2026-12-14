import { OFFLINE_IMAGES_CACHE, type OfflineStore } from "./db";

const HOUR_MS = 60 * 60_000;
const RETRY_LATER_MS = HOUR_MS;
const RETRY_MISSING_MS = 7 * 24 * HOUR_MS;
const PUBLISHER_BYTES = 500 * 1024 * 1024;
const PUBLISHER_IMAGE_BYTES = 8 * 1024 * 1024;
const FREE_BYTES = 100 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 30_000;
const CONCURRENT_IMAGES = 3;
const SAVE_LEDGER_EVERY = 20;
const FAILURES_IN_A_ROW = 6;

export interface OfflineImage {
  url: string;
  articleId: string;
  fromPublisher: boolean;
}

export type ImageOutcome =
  | { savedBytes: number }
  | "missing"
  | "later"
  | "stop";

export interface OfflineImageCache {
  savedUrls(): Promise<Set<string>>;
  savedBytes(url: string): Promise<number>;
  remove(urls: string[]): Promise<void>;
  save(image: OfflineImage, signal?: AbortSignal): Promise<ImageOutcome>;
}

export interface ImageLedger {
  readerId: string;
  bytes: Record<string, number>;
  retryAt: Record<string, number>;
}

async function wantedImages(store: OfflineStore, readerId: string) {
  const records = (await store.listArticleCards()).filter(
    (record) => record.readerId === readerId,
  );
  const rank = (record: (typeof records)[number]) => {
    const started = record.isBook
      ? (record.bookProgress?.unit ?? -1) >= 0
      : (record.resume?.percent ?? 0) > 0;
    if (started) return 0;
    return record.isBook ? 2 : 1;
  };
  records.sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt);
  const wanted = new Map<string, OfflineImage>();
  for (const { articleId, isBook, imageUrls } of records)
    for (const url of imageUrls)
      if (!wanted.has(url))
        wanted.set(url, { url, articleId, fromPublisher: !isBook });
  return wanted;
}

export async function syncOfflineImages(
  store: OfflineStore,
  cache: OfflineImageCache,
  readerId: string,
  {
    now = Date.now(),
    signal,
  }: {
    now?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ finished: boolean }> {
  const [wanted, saved, previous] = await Promise.all([
    wantedImages(store, readerId),
    cache.savedUrls(),
    store.getImageLedger(readerId),
  ]);
  if (signal?.aborted) return { finished: false };
  await cache.remove([...saved].filter((url) => !wanted.has(url)));

  const keep = (
    entries: Record<string, number>,
    has: (url: string) => boolean,
  ) => Object.fromEntries(Object.entries(entries).filter(([url]) => has(url)));
  const ledger: ImageLedger = {
    readerId,
    bytes: keep(
      previous?.bytes ?? {},
      (url) => wanted.has(url) && saved.has(url),
    ),
    retryAt: keep(previous?.retryAt ?? {}, (url) => wanted.has(url)),
  };
  const unlisted = [...saved].filter(
    (url) => wanted.get(url)?.fromPublisher && ledger.bytes[url] === undefined,
  );
  const sizes = await Promise.all(unlisted.map((url) => cache.savedBytes(url)));
  unlisted.forEach((url, index) => {
    ledger.bytes[url] = sizes[index] ?? 0;
  });
  if (signal?.aborted) return { finished: false };
  let publisherBytes = Object.entries(ledger.bytes).reduce(
    (total, [url, bytes]) =>
      wanted.get(url)?.fromPublisher ? total + bytes : total,
    0,
  );

  const queue = [...wanted.values()].filter(
    ({ url }) => !saved.has(url) && (ledger.retryAt[url] ?? 0) <= now,
  );
  let stopped = false;
  let unsaved = 0;
  let failuresInARow = 0;
  let signedOut = false;
  const worker = async () => {
    while (!stopped && !signal?.aborted) {
      const image = queue.shift();
      if (!image) return;
      if (image.fromPublisher && publisherBytes >= PUBLISHER_BYTES) continue;
      const outcome = await cache.save(image, signal);
      if (signal?.aborted) return;
      if (outcome === "stop") {
        stopped = true;
        return;
      }
      if (outcome === "missing" || outcome === "later")
        ledger.retryAt[image.url] =
          now + (outcome === "missing" ? RETRY_MISSING_MS : RETRY_LATER_MS);
      else {
        if ((await store.getSession())?.readerId !== readerId) {
          await cache.remove([image.url]);
          signedOut = true;
          stopped = true;
          return;
        }
        ledger.bytes[image.url] = outcome.savedBytes;
        delete ledger.retryAt[image.url];
        if (image.fromPublisher) publisherBytes += outcome.savedBytes;
      }
      failuresInARow = outcome === "later" ? failuresInARow + 1 : 0;
      if (failuresInARow >= FAILURES_IN_A_ROW) stopped = true;
      unsaved += 1;
      if (unsaved >= SAVE_LEDGER_EVERY) {
        unsaved = 0;
        await store.saveImageLedger(ledger);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_IMAGES }, worker));
  if (signal?.aborted || signedOut) return { finished: false };
  await store.saveImageLedger(ledger);
  return { finished: !stopped };
}

const disconnected = () => navigator.onLine === false;

async function deviceIsFull() {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  if (!estimate?.quota) return false;
  return estimate.quota - (estimate.usage ?? 0) < FREE_BYTES;
}

async function bodyWithin(response: Response, limit: number) {
  const type = response.headers.get("content-type") ?? "";
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) {
    const whole = await response.blob();
    return whole.size > limit ? null : whole;
  }
  const reader = response.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return new Blob(parts, { type });
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
}

export function browserImageCache(
  askServer: (image: OfflineImage, signal: AbortSignal) => Promise<Response>,
): OfflineImageCache {
  const closedHosts = new Set<string>();

  const direct = (url: string, signal: AbortSignal) =>
    fetch(url, {
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });

  const fromPublisher = async (image: OfflineImage, signal: AbortSignal) => {
    const { host } = new URL(image.url);
    if (!closedHosts.has(host))
      try {
        const response = await direct(image.url, signal);
        const type = response.headers.get("content-type") ?? "";
        if (response.ok && type.toLowerCase().startsWith("image/"))
          return response;
      } catch {
        if (signal.aborted) throw signal.reason;
        closedHosts.add(host);
      }
    return askServer(image, signal);
  };

  return {
    async savedUrls() {
      if (typeof caches === "undefined") return new Set();
      const cache = await caches.open(OFFLINE_IMAGES_CACHE);
      return new Set((await cache.keys()).map((request) => request.url));
    },

    async savedBytes(url) {
      const cache = await caches.open(OFFLINE_IMAGES_CACHE);
      const saved = await cache.match(url, { ignoreVary: true });
      return saved ? (await saved.blob()).size : 0;
    },

    async remove(urls) {
      if (typeof caches === "undefined" || urls.length === 0) return;
      const cache = await caches.open(OFFLINE_IMAGES_CACHE);
      await Promise.all(
        urls.map((url) => cache.delete(url, { ignoreVary: true })),
      );
    },

    async save(image, signal) {
      if (typeof caches === "undefined" || disconnected()) return "stop";
      if (await deviceIsFull()) return "stop";
      const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response: Response;
      let body: Blob;
      try {
        response = await (image.fromPublisher
          ? fromPublisher(image, deadline)
          : direct(image.url, deadline));
        if ([401, 403, 429].includes(response.status) && image.fromPublisher)
          return "stop";
        if (response.status >= 500) return "later";
        if (!response.ok) return "missing";
        const read = image.fromPublisher
          ? await bodyWithin(response, PUBLISHER_IMAGE_BYTES)
          : await response.blob();
        if (!read) return "missing";
        body = read;
      } catch {
        return signal?.aborted || disconnected() ? "stop" : "later";
      }
      if (signal?.aborted) return "stop";
      try {
        const cache = await caches.open(OFFLINE_IMAGES_CACHE);
        await cache.put(
          image.url,
          new Response(body, {
            headers: {
              "Content-Type":
                response.headers.get("content-type") ??
                "application/octet-stream",
            },
          }),
        );
      } catch {
        return "stop";
      }
      return { savedBytes: body.size };
    },
  };
}
