const OFFLINE_CACHE = "marginalia-offline-v2";
const SHELL_CACHE = "marginalia-shell-v2";
const ASSET_CACHE = "marginalia-assets-v2";
const IMAGES_CACHE = "marginalia-offline-images-v1";
const OFFLINE = "/offline.html";
const SLOW_NETWORK_MS = 4000;
const KEEP_CACHES = new Set([
  OFFLINE_CACHE,
  SHELL_CACHE,
  ASSET_CACHE,
  IMAGES_CACHE,
]);

function shellKeyFor(pathname) {
  if (pathname === "/") return "/";
  if (pathname === "/library") return "/library";
  if (pathname.startsWith("/read/")) return "/read/_offline";
  return null;
}

function isImmutableAsset(pathname) {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname.startsWith("/phonon/") ||
    pathname.startsWith("/offline-answers/") ||
    pathname === "/dictionary/english-2026.tsv.gz"
  );
}

function isRevalidatedAsset(pathname) {
  return pathname.startsWith("/icons/") || pathname === "/manifest.webmanifest";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(OFFLINE_CACHE).then(async (cache) => {
      await cache.add(new Request(OFFLINE, { cache: "reload" }));
      await self.skipWaiting();
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) => key.startsWith("marginalia-") && !KEEP_CACHES.has(key),
          )
          .map((key) => caches.delete(key)),
      );
      if (self.registration?.navigationPreload) {
        await self.registration.navigationPreload.enable().catch(() => {});
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_USER_CACHES") {
    event.waitUntil(caches.delete(IMAGES_CACHE));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    if (request.destination !== "image") return;
    event.respondWith(
      (async () => {
        const cached = await caches.match(request, {
          cacheName: IMAGES_CACHE,
          ignoreVary: true,
        });
        if (cached) return cached;
        return fetch(request);
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/api/") || url.searchParams.has("_rsc")) return;

  if (isImmutableAsset(url.pathname)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request, { cacheName: ASSET_CACHE });
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(ASSET_CACHE);
          await cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })(),
    );
    return;
  }

  if (isRevalidatedAsset(url.pathname)) {
    const network = fetch(request).then(async (response) => {
      if (response.ok) {
        const cache = await caches.open(ASSET_CACHE);
        await cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    });
    event.waitUntil(network.catch(() => {}));
    event.respondWith(
      (async () => {
        const cached = await caches.match(request, { cacheName: ASSET_CACHE });
        if (cached) return cached;
        return await network;
      })(),
    );
    return;
  }

  const isShellWarm =
    request.headers && request.headers.get("x-marginalia-shell-warm") === "1";
  if (request.mode !== "navigate" && !isShellWarm) return;

  const shellKey = shellKeyFor(url.pathname);
  const network = (async () => {
    const preloaded =
      request.mode === "navigate"
        ? await Promise.resolve(event.preloadResponse).catch(() => undefined)
        : undefined;
    const response = preloaded || (await fetch(request));
    const contentType = response.headers
      ? response.headers.get("content-type") || ""
      : "";
    if (
      response.ok &&
      shellKey &&
      contentType.toLowerCase().includes("text/html")
    ) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(shellKey, response.clone()).catch(() => {});
    }
    return response;
  })();
  event.waitUntil(network.catch(() => {}));
  event.respondWith(
    (async () => {
      const savedShell = shellKey
        ? await caches.match(shellKey, { cacheName: SHELL_CACHE })
        : undefined;
      try {
        if (!savedShell || isShellWarm) return await network;
        return await Promise.race([
          network,
          new Promise((resolve) => {
            setTimeout(() => resolve(savedShell), SLOW_NETWORK_MS);
          }),
        ]);
      } catch {
        if (savedShell) return savedShell;
        const fallback = await caches.match(OFFLINE, {
          cacheName: OFFLINE_CACHE,
        });
        return fallback ?? Response.error();
      }
    })(),
  );
});
