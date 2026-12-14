import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineStore } from "./db";
import {
  browserImageCache,
  type ImageLedger,
  type ImageOutcome,
  type OfflineImageCache,
  syncOfflineImages,
} from "./images";
import type { OfflineArticleRecord } from "./types";

const HOUR = 60 * 60_000;

const article = (
  articleId: string,
  imageUrls: string[],
  extra: Partial<OfflineArticleRecord> = {},
) =>
  ({
    articleId,
    readerId: "ann",
    isBook: false,
    createdAt: 1,
    resume: null,
    bookProgress: null,
    imageUrls,
    ...extra,
  }) as OfflineArticleRecord;

function library(records: OfflineArticleRecord[]) {
  let ledger: ImageLedger | null = null;
  return {
    records,
    listArticleCards: async () => records,
    getSession: async () => ({ readerId: "ann" }),
    getImageLedger: async () => ledger,
    saveImageLedger: async (next: ImageLedger) => {
      ledger = structuredClone(next);
    },
  } as unknown as OfflineStore & { records: OfflineArticleRecord[] };
}

function device(outcomeOf: (url: string) => ImageOutcome) {
  const saved = new Set<string>();
  const sizes = new Map<string, number>();
  const asked: string[] = [];
  const cache: OfflineImageCache = {
    savedUrls: async () => new Set(saved),
    savedBytes: async (url) => sizes.get(url) ?? 0,
    remove: async (urls) => {
      for (const url of urls) saved.delete(url);
    },
    save: async ({ url }) => {
      asked.push(url);
      const outcome = outcomeOf(url);
      if (typeof outcome === "object") {
        saved.add(url);
        sizes.set(url, outcome.savedBytes);
      }
      return outcome;
    },
  };
  return { cache, saved, asked };
}

const ok = () => ({ savedBytes: 10 });

describe("pictures for offline reading", () => {
  it("saves pictures of started items first and each picture once", async () => {
    const { cache, saved, asked } = device(ok);
    const store = library([
      article("book", ["b"], { isBook: true }),
      article("new", ["n", "shared"], { createdAt: 9 }),
      article("started", ["s", "shared"], {
        resume: { percent: 5, lastActivityAt: 1 },
      }),
      article("someone-else", ["x"], { readerId: "ben" }),
    ]);

    expect(await syncOfflineImages(store, cache, "ann")).toEqual({
      finished: true,
    });
    await syncOfflineImages(store, cache, "ann");

    expect(asked).toEqual(["s", "shared", "n", "b"]);
    expect([...saved].sort()).toEqual(["b", "n", "s", "shared"]);
  });

  it("removes pictures no saved item uses any more", async () => {
    const { cache, saved } = device(ok);
    const store = library([article("a", ["a"]), article("b", ["b"])]);
    await syncOfflineImages(store, cache, "ann");
    store.records.pop();
    await syncOfflineImages(store, cache, "ann");
    expect([...saved]).toEqual(["a"]);
  });

  it("asks again for a missing picture after a week and a failed one after an hour", async () => {
    const { cache, asked } = device((url) =>
      url === "gone" ? "missing" : "later",
    );
    const store = library([article("a", ["gone", "slow"])]);
    const askedAt = async (now: number) => {
      asked.length = 0;
      await syncOfflineImages(store, cache, "ann", { now });
      return [...asked];
    };
    expect(await askedAt(0)).toEqual(["gone", "slow"]);
    expect(await askedAt(HOUR - 1)).toEqual([]);
    expect(await askedAt(HOUR)).toEqual(["slow"]);
    expect(await askedAt(7 * 24 * HOUR)).toEqual(["gone", "slow"]);
  });

  it("stops when the device or the server can't take more, and continues later", async () => {
    let full = true;
    const { cache, saved } = device(() => (full ? "stop" : ok()));
    const store = library([article("a", ["1", "2", "3", "4", "5"])]);
    expect(await syncOfflineImages(store, cache, "ann")).toEqual({
      finished: false,
    });
    full = false;
    expect(await syncOfflineImages(store, cache, "ann")).toEqual({
      finished: true,
    });
    expect(saved.size).toBe(5);
  });

  it("gives up on a run where every picture fails", async () => {
    const { cache, asked } = device(() => "later");
    const urls = Array.from({ length: 50 }, (_, n) => String(n));
    expect(
      await syncOfflineImages(library([article("a", urls)]), cache, "ann"),
    ).toEqual({ finished: false });
    expect(asked.length).toBeLessThan(10);
  });

  it("stops at 500 MB of article pictures but still saves a book's", async () => {
    const { cache, saved } = device(() => ({ savedBytes: 250 * 1024 * 1024 }));
    const store = library([
      article("a", ["1", "2", "3", "4", "5", "6", "7", "8"]),
      article("book", ["figure"], { isBook: true }),
    ]);
    await syncOfflineImages(store, cache, "ann");
    expect(saved.has("figure")).toBe(true);
    expect(saved.size).toBeLessThanOrEqual(5);
    await syncOfflineImages(store, cache, "ann");
    expect(saved.size).toBeLessThanOrEqual(5);
  });

  it("counts pictures from a run that stopped before it wrote its list", async () => {
    const stopping = new AbortController();
    const { cache, saved } = device(() => {
      if (saved.size === 1) stopping.abort();
      return { savedBytes: 250 * 1024 * 1024 };
    });
    const store = library([article("a", ["1", "2", "3", "4"])]);
    await syncOfflineImages(store, cache, "ann", { signal: stopping.signal });
    expect(saved.size).toBe(2);
    expect(await store.getImageLedger("ann")).toBeNull();

    await syncOfflineImages(store, cache, "ann");
    expect(saved.size).toBe(2);
  });

  it("writes nothing after the reader signs out", async () => {
    const leaving = new AbortController();
    const { cache } = device(() => {
      leaving.abort();
      return ok();
    });
    const store = library([article("a", ["1", "2"])]);
    const save = vi.spyOn(store, "saveImageLedger");
    await syncOfflineImages(store, cache, "ann", { signal: leaving.signal });
    expect(save).not.toHaveBeenCalled();
  });

  it("removes a picture that another tab saved after the reader signed out", async () => {
    const { cache, saved } = device(ok);
    const store = library([article("a", ["1", "2"])]);
    store.getSession = async () => null;
    const save = vi.spyOn(store, "saveImageLedger");
    expect(await syncOfflineImages(store, cache, "ann")).toEqual({
      finished: false,
    });
    expect(saved.size).toBe(0);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("saving one picture", () => {
  afterEach(() => vi.unstubAllGlobals());

  const picture = (status = 200, type = "image/png") =>
    new Response(status === 200 ? "bytes" : null, {
      status,
      headers: { "content-type": type },
    });

  function browser(site: (url: string) => Promise<Response>) {
    const put = vi.fn(async () => {});
    const fetched = vi.fn(site);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("caches", {
      open: async () => ({ put, match: async () => picture() }),
    });
    return { put, fetched };
  }
  const image = (url: string) => ({
    url,
    articleId: "a",
    fromPublisher: true,
  });

  it("takes a picture straight from a site that allows it, without cookies", async () => {
    const { put, fetched } = browser(async () => picture());
    const server = vi.fn();
    const cache = browserImageCache(server);
    expect(await cache.save(image("https://open.example/1.png"))).toEqual({
      savedBytes: 5,
    });
    expect(fetched).toHaveBeenCalledWith(
      "https://open.example/1.png",
      expect.objectContaining({
        credentials: "omit",
        referrerPolicy: "no-referrer",
      }),
    );
    expect(server).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("asks Marginalia's server for a site that refuses, and remembers the site", async () => {
    const { put, fetched } = browser(async () => {
      throw new TypeError("Failed to fetch");
    });
    const server = vi.fn(async () => picture());
    const cache = browserImageCache(server);
    await cache.save(image("https://closed.example/1.png"));
    await cache.save(image("https://closed.example/2.png"));
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(server).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, "missing"],
    [413, "missing"],
    [502, "later"],
    [429, "stop"],
    [401, "stop"],
  ])("turns the server's %i into %s", async (status, outcome) => {
    const { put } = browser(async () => picture(404));
    const cache = browserImageCache(async () => picture(status));
    expect(await cache.save(image("https://site.example/1.png"))).toBe(outcome);
    expect(put).not.toHaveBeenCalled();
  });

  it("stops reading a site's picture once it is too large", async () => {
    const megabyte = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1;
            controller.enqueue(megabyte);
          },
        }),
        { headers: { "content-type": "image/png" } },
      );
    const { put } = browser(async (url) =>
      url.endsWith("declared.png")
        ? new Response("bytes", {
            headers: {
              "content-type": "image/png",
              "content-length": String(9 * 1024 * 1024),
            },
          })
        : endless(),
    );
    const cache = browserImageCache(vi.fn());
    expect(await cache.save(image("https://site.example/declared.png"))).toBe(
      "missing",
    );
    expect(await cache.save(image("https://site.example/endless.png"))).toBe(
      "missing",
    );
    expect(sent).toBeLessThan(12);
    expect(put).not.toHaveBeenCalled();
  });

  it("measures a picture that is already saved", async () => {
    browser(async () => picture());
    expect(
      await browserImageCache(vi.fn()).savedBytes("https://site.example/1.png"),
    ).toBe(5);
  });

  it("saves nothing that arrives after sign-out", async () => {
    const leaving = new AbortController();
    const { put } = browser(async () => {
      leaving.abort();
      return picture();
    });
    const cache = browserImageCache(vi.fn());
    expect(
      await cache.save(image("https://site.example/1.png"), leaving.signal),
    ).toBe("stop");
    expect(put).not.toHaveBeenCalled();
  });
});
