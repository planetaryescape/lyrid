import { afterEach, expect, it, vi } from "vitest";
import { pruneShellAssets, warmShellRoutes } from "./warm-shell";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reclaims old app bundles without evicting saved voices, words or offline answers", async () => {
  const origin = "https://reader.example";
  const needed = new Set(["/_next/static/current.js?v=7"]);
  const old = Array.from(
    { length: 601 },
    (_, i) => new Request(`${origin}/_next/static/unused${i}.js`),
  );
  const stored = [
    ...old,
    ...[
      ...needed,
      "/phonon/0.8.1-en/model.q8.gguf",
      "/dictionary/english-2026.tsv.gz",
      "/offline-answers/0.20.1/worker.js",
      "/offline-answers/0.20.1/litertlm_wasm_internal.wasm",
    ].map((file) => new Request(origin + file)),
  ];
  const remove = vi.fn<Cache["delete"]>(async () => true);
  const cache = {
    keys: async () => stored,
    delete: remove,
  };
  await pruneShellAssets(cache, needed);
  expect(remove.mock.calls.map(([r]) => r)).toEqual(old);
});

it("skips shell warming when offline downloads are disabled", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("navigator", {
    serviceWorker: { ready: Promise.resolve(), controller: {} },
  });
  vi.stubGlobal("window", {
    localStorage: { getItem: () => "off" },
  });
  await warmShellRoutes();
  expect(fetchSpy).not.toHaveBeenCalled();
});
