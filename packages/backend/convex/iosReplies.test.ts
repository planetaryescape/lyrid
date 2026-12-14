/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sampleReplies } from "../test/iosReplies/story";

const modules = import.meta.glob("./**/*.ts");
const screens = import.meta.glob<string>("../../../apps/ios/Desk/*.swift", {
  query: "?raw",
  import: "default",
  eager: true,
});
const bridge = import.meta.glob<{
  readerPaths: Record<string, ReadonlySet<string>>;
}>("../../../apps/web/src/lib/ios-reader-paths.ts", { eager: true });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps the iPhone app's sample replies equal to the real ones", async () => {
  const replies = await sampleReplies(modules);

  const named = new Set(
    Object.values(screens).flatMap((source) =>
      Array.from(
        source.matchAll(/"((?:actions\/)?[a-z]\w+:[a-z]\w+)"/g),
        ([, path]) => path,
      ),
    ),
  );
  const [{ readerPaths }] = Object.values(bridge);
  const used = Object.entries(readerPaths).flatMap(([kind, paths]) =>
    [...paths]
      .filter((path) => named.has(path))
      .map((path) => `${kind} ${path}`),
  );
  const recorded = Object.keys(replies).map((key) => key.replace(/ \(.+/, ""));
  expect([...new Set(recorded)].sort()).toEqual(used.sort());

  const lines = Object.entries(replies)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(
      ([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
    );
  await expect(`{\n${lines.join(",\n")}\n}\n`).toMatchFileSnapshot(
    "../../../apps/ios/Tests/Fixtures/account.json",
  );
}, 60_000);
