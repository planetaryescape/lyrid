const ASSET_CACHE = "marginalia-assets-v2";
const ROUTES = ["/", "/library", "/read/_offline"];
const MAX_ASSETS = 600;
const FETCH_TIMEOUT_MS = 20_000;
const CONTROL_TIMEOUT_MS = 10_000;

export function shellAssets(html: string): string[] {
  return [
    ...new Set(
      Array.from(
        html.matchAll(/\/_next\/static\/[^"'\\\s<>)]+/g),
        ([path]) => path,
      ),
    ),
  ];
}

async function loadLazyParts() {
  await Promise.allSettled([
    import("@/components/note-editor"),
    import("@/components/site-header"),
    import("@/components/desk/desk"),
    import("@/components/idea-map"),
  ]);
  return performance
    .getEntriesByType("resource")
    .map((entry) => new URL(entry.name))
    .filter(
      (url) =>
        url.origin === window.location.origin &&
        url.pathname.startsWith("/_next/static/"),
    )
    .map((url) => url.pathname + url.search);
}

async function fetchShell(route: string) {
  const response = await fetch(route, {
    credentials: "same-origin",
    headers: { "x-marginalia-shell-warm": "1" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  return response.ok ? shellAssets(await response.text()) : [];
}

async function underControl() {
  const worker = navigator.serviceWorker;
  await worker.ready;
  if (worker.controller) return true;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), CONTROL_TIMEOUT_MS);
    worker.addEventListener(
      "controllerchange",
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      { once: true },
    );
  });
}

export async function warmShellRoutes() {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator))
    return;
  if (!(await underControl())) return;
  const needed = new Set(
    (await Promise.all([...ROUTES.map(fetchShell), loadLazyParts()])).flat(),
  );
  const cache = await caches.open(ASSET_CACHE);
  for (const path of needed)
    if (!(await cache.match(path)))
      await cache
        .add(
          new Request(path, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
        )
        .catch(() => {});
  await pruneShellAssets(cache, needed);
}

export async function pruneShellAssets(
  cache: Pick<Cache, "keys" | "delete">,
  needed: Set<string>,
) {
  const stored = await cache.keys();
  if (stored.length <= MAX_ASSETS) return;
  for (const request of stored) {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith("/_next/static/") &&
      !needed.has(url.pathname + url.search)
    )
      await cache.delete(request);
  }
}
