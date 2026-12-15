import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readerPaths } from "./ios-reader-paths";

const repository = join(import.meta.dirname, "../../../..");
const desk = join(repository, "apps/ios/Desk");
const convex = join(repository, "packages/backend/convex");
const allowed = new Set(
  Object.values(readerPaths).flatMap((paths) => [...paths]),
);

it("lets the app call every function its screens name", () => {
  const named = readdirSync(desk)
    .filter((file) => file.endsWith(".swift"))
    .flatMap((file) =>
      Array.from(
        readFileSync(join(desk, file), "utf8").matchAll(
          /"((?:actions\/)?[a-z]\w+:[a-z]\w+)"/g,
        ),
        ([, path]) => path,
      ),
    );
  expect(named.length).toBeGreaterThan(50);
  const modelIds = new Set(["device:ios", "device:browser"]);
  expect(
    named.filter((path) => !modelIds.has(path) && !allowed.has(path)),
  ).toEqual([]);
});

it("names only functions the server has, with the right kind", () => {
  const endpoints = new Set([
    "library:find",
    "library:search",
    "library:ask",
    "companion:respond",
  ]);
  const wrong = Object.entries(readerPaths).flatMap(([kind, paths]) =>
    [...paths]
      .filter((path) => !endpoints.has(path))
      .filter((path) => {
        const [file, name] = path.split(":");
        const source = readFileSync(join(convex, `${file}.ts`), "utf8");
        const builder = `${kind}|(?:owner|public)${kind[0].toUpperCase()}${kind.slice(1)}`;
        return !new RegExp(`export const ${name} = (?:${builder})\\(`).test(
          source,
        );
      }),
  );
  expect(wrong).toEqual([]);
});
