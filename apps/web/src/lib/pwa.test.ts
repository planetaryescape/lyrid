import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import manifest from "../app/manifest";

const publicFile = (name: string) =>
  new URL(`../../public/${name}`, import.meta.url);
const source = readFileSync(publicFile("sw.js"), "utf8");

interface WorkerEvent {
  request?: {
    url: string;
    mode: RequestMode;
    method: string;
    destination?: string;
    headers?: Headers;
  };
  data?: unknown;
  preloadResponse?: Promise<Response | undefined>;
  waitUntil: (work: Promise<unknown>) => void;
  respondWith: (response: Promise<Response>) => void;
}

function worker() {
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const store = new Map<string, Map<string, Response>>();
  const cacheBucket = (name: string) => {
    let bucket = store.get(name);
    if (!bucket) {
      bucket = new Map();
      store.set(name, bucket);
    }
    return bucket;
  };
  const keyOf = (input: RequestInfo | URL) =>
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  const fallback = new Response("offline fallback");
  cacheBucket("marginalia-offline-v2").set("/offline.html", fallback);

  const add = vi.fn(async (req: RequestInfo | URL) => {
    cacheBucket("marginalia-offline-v2").set(keyOf(req), fallback);
  });
  const put = vi.fn(
    async (name: string, req: RequestInfo | URL, res: Response) => {
      cacheBucket(name).set(keyOf(req), res);
    },
  );

  const caches = {
    open: vi.fn(async (name: string) => ({
      add,
      put: (req: RequestInfo | URL, res: Response) => put(name, req, res),
    })),
    keys: vi.fn(async () => [
      "another-app-cache",
      "marginalia-offline-v1",
      "marginalia-offline-v2",
      "marginalia-shell-v2",
      "marginalia-assets-v2",
      "marginalia-offline-images-v1",
    ]),
    delete: vi.fn(async (name: string) => store.delete(name)),
    match: vi.fn(
      async (req: RequestInfo | URL, opts?: { cacheName?: string }) => {
        const key = keyOf(req);
        if (opts?.cacheName) return store.get(opts.cacheName)?.get(key);
        for (const bucket of store.values()) {
          if (bucket.has(key)) return bucket.get(key);
        }
        return undefined;
      },
    ),
  };

  const fetch = vi.fn(
    async () =>
      new Response("<html>fresh page</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
  );

  const navigationPreload = {
    enable: vi.fn().mockResolvedValue(undefined),
  };

  const self = {
    location: { origin: "https://reader.example" },
    skipWaiting: vi.fn().mockResolvedValue(undefined),
    clients: { claim: vi.fn().mockResolvedValue(undefined) },
    registration: { navigationPreload },
    addEventListener: (name: string, handler: (event: WorkerEvent) => void) =>
      listeners.set(name, handler),
  };

  class WorkerRequest extends Request {
    constructor(input: string, init?: RequestInit) {
      super(new URL(input, self.location.origin), init);
    }
  }

  runInNewContext(source, {
    self,
    caches,
    fetch,
    Request: WorkerRequest,
    Response,
    Headers,
    URL,
    setTimeout: (run: () => void) => setTimeout(run, 0),
  });

  const dispatch = async (
    name: string,
    url = "https://reader.example/",
    mode: RequestMode = "navigate",
    method = "GET",
    extra: {
      destination?: string;
      headers?: Record<string, string>;
      data?: unknown;
      preloadResponse?: Promise<Response | undefined>;
    } = {},
  ) => {
    let result: Promise<Response> | undefined;
    let work: Promise<unknown> | undefined;
    const request = {
      url,
      mode,
      method,
      destination: extra.destination ?? "",
      headers: new Headers(extra.headers),
    };
    listeners.get(name)?.({
      request,
      data: extra.data,
      preloadResponse: extra.preloadResponse,
      waitUntil: (promise) => {
        work = promise;
      },
      respondWith: (promise) => {
        result = promise;
      },
    });
    if (result) return result;
    await work;
    return undefined;
  };

  return {
    dispatch,
    caches,
    store,
    add,
    put,
    fetch,
    self,
    fallback,
    navigationPreload,
  };
}

describe("PWA resources", () => {
  it("offers a same-origin standalone launch and real PNG icons with declared dimensions", () => {
    const app = manifest();
    expect(app.display).toBe("standalone");
    expect(
      new URL(app.start_url ?? "", "https://reader.example").pathname,
    ).toBe("/");
    for (const icon of app.icons ?? []) {
      const png = readFileSync(publicFile(icon.src.replace(/^\//, "")));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(icon.sizes).toBe(
        `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,
      );
    }
    expect(app.icons?.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  it("installs a self-contained offline fallback page", async () => {
    const w = worker();
    await w.dispatch("install");
    expect(w.add).toHaveBeenCalledTimes(1);
    const firstArg = w.add.mock.calls[0]?.[0];
    const reqUrl =
      typeof firstArg === "string"
        ? firstArg
        : firstArg instanceof URL
          ? firstArg.href
          : firstArg?.url;
    expect(reqUrl).toMatch(/\/offline.html$/);
    const html = readFileSync(publicFile("offline.html"), "utf8");
    expect(html).not.toMatch(/<(script|link|img)\b/);
    expect(html).toContain("sync your unread library");
  });

  it("caches app shell HTML for /, /library, and /read/* and serves the cached /read/* shell offline for any article", async () => {
    const w = worker();
    const online = await w.dispatch(
      "fetch",
      "https://reader.example/read/article-1",
    );
    expect(await online?.text()).toBe("<html>fresh page</html>");
    expect(w.store.get("marginalia-shell-v2")?.has("/read/_offline")).toBe(
      true,
    );

    w.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const offline = await w.dispatch(
      "fetch",
      "https://reader.example/read/article-999",
    );
    expect(await offline?.text()).toBe("<html>fresh page</html>");
  });

  it("opens the saved page when the network accepts the request and never answers", async () => {
    const w = worker();
    await w.dispatch("fetch", "https://reader.example/read/article-1");
    w.fetch.mockReturnValue(new Promise<Response>(() => {}));
    const saved = await w.dispatch(
      "fetch",
      "https://reader.example/read/article-2",
    );
    expect(await saved?.text()).toBe("<html>fresh page</html>");
  });

  it.each([
    ["https://reader.example/read/article-1", "navigate"],
    ["https://reader.example/_next/static/chunks/main.js", "cors"],
  ] as const)(
    "returns the network answer when the device can't store it: %s",
    async (url, mode) => {
      const w = worker();
      w.put.mockRejectedValue(new DOMException("Full", "QuotaExceededError"));
      const response = await w.dispatch("fetch", url, mode);
      expect(await response?.text()).toBe("<html>fresh page</html>");
    },
  );

  it("falls back to offline.html when a navigation loses connection without a cached shell", async () => {
    const w = worker();
    w.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const response = await w.dispatch("fetch", "https://reader.example/notes");
    expect(response).toBe(w.fallback);
  });

  it.each([
    "/_next/static/chunks/main.js",
    "/offline-answers/0.20.1/worker.js",
    "/offline-answers/0.20.1/litertlm_wasm_internal.wasm",
  ])("serves %s offline after the first request", async (path) => {
    const w = worker();
    w.fetch.mockResolvedValue(
      new Response("console.log('chunk')", { status: 200 }),
    );
    const first = await w.dispatch(
      "fetch",
      `https://reader.example${path}`,
      "cors",
      "GET",
    );
    expect(await first?.text()).toBe("console.log('chunk')");
    expect(w.fetch).toHaveBeenCalledTimes(1);

    const second = await w.dispatch(
      "fetch",
      `https://reader.example${path}`,
      "cors",
      "GET",
    );
    expect(await second?.text()).toBe("console.log('chunk')");
    expect(w.fetch).toHaveBeenCalledTimes(1);
  });

  it("serves cached book images offline and clears user image cache on sign-out message", async () => {
    const w = worker();
    const cachedImage = new Response("png-bytes", { status: 200 });
    w.store
      .get("marginalia-offline-images-v1")
      ?.set("https://convex.example/api/storage/1", cachedImage) ??
      w.store.set(
        "marginalia-offline-images-v1",
        new Map([["https://convex.example/api/storage/1", cachedImage]]),
      );

    const hit = await w.dispatch(
      "fetch",
      "https://convex.example/api/storage/1",
      "cors",
      "GET",
      { destination: "image" },
    );
    expect(hit).toBe(cachedImage);
    expect(w.fetch).not.toHaveBeenCalled();

    await w.dispatch("message", "https://reader.example/", "navigate", "GET", {
      data: { type: "CLEAR_USER_CACHES" },
    });
    expect(w.caches.delete).toHaveBeenCalledWith(
      "marginalia-offline-images-v1",
    );
  });

  it.each([
    ["https://reader.example/api/engagement", "cors", "POST"],
    ["https://reader.example/api/library/search", "cors", "GET"],
    ["https://reader.example/read/private-article?_rsc=123", "cors", "GET"],
    ["https://backend.example/api/library", "cors", "POST"],
    ["https://other.example/", "navigate", "GET"],
  ] as const)(
    "leaves API, RSC, and external non-image traffic alone: %s",
    async (url, mode, method) => {
      const w = worker();
      expect(await w.dispatch("fetch", url, mode, method)).toBeUndefined();
      expect(w.fetch).not.toHaveBeenCalled();
    },
  );

  it("does not mask server errors as an offline page", async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response("Server error", { status: 500 }));
    expect((await w.dispatch("fetch"))?.status).toBe(500);
  });

  it("cleans up only obsolete Lyrid caches and enables navigation preload", async () => {
    const w = worker();
    await w.dispatch("activate");
    expect(w.caches.delete.mock.calls).toEqual([["marginalia-offline-v1"]]);
    expect(w.navigationPreload.enable).toHaveBeenCalledOnce();
    expect(w.self.clients.claim).toHaveBeenCalledOnce();
  });

  it("uses navigation preload response before fetching on navigation requests", async () => {
    const w = worker();
    const preloaded = new Response("<html>preloaded page</html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    const response = await w.dispatch(
      "fetch",
      "https://reader.example/library",
      "navigate",
      "GET",
      { preloadResponse: Promise.resolve(preloaded) },
    );
    expect(await response?.text()).toBe("<html>preloaded page</html>");
    expect(w.fetch).not.toHaveBeenCalled();
    expect(w.store.get("marginalia-shell-v2")?.has("/library")).toBe(true);
  });

  it.each(["/manifest.webmanifest", "/icons/icon-192.png"])(
    "uses stale-while-revalidate for unversioned %s",
    async (path) => {
      const w = worker();
      w.fetch
        .mockResolvedValueOnce(new Response("v1", { status: 200 }))
        .mockResolvedValueOnce(new Response("v2", { status: 200 }));
      const first = await w.dispatch(
        "fetch",
        `https://reader.example${path}`,
        "cors",
        "GET",
      );
      expect(await first?.text()).toBe("v1");
      const second = await w.dispatch(
        "fetch",
        `https://reader.example${path}`,
        "cors",
        "GET",
      );
      expect(await second?.text()).toBe("v1");
      expect(w.fetch).toHaveBeenCalledTimes(2);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const third = await w.dispatch(
        "fetch",
        `https://reader.example${path}`,
        "cors",
        "GET",
      );
      expect(await third?.text()).toBe("v2");
    },
  );

  it("ships a valid favicon.ico and light-mode safe-area offline.html", () => {
    const ico = readFileSync(publicFile("favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);
    const html = readFileSync(publicFile("offline.html"), "utf8");
    expect(html).toContain("prefers-color-scheme: light");
    expect(html).toContain("#faf8f5");
    expect(html).toContain("env(safe-area-inset-top)");
    expect(html).toContain("env(safe-area-inset-right)");
    expect(html).toContain("env(safe-area-inset-bottom)");
    expect(html).toContain("env(safe-area-inset-left)");
  });
});
