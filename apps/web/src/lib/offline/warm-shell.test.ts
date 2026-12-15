import { expect, it, vi } from "vitest";
import { pruneShellAssets } from "./warm-shell";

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
