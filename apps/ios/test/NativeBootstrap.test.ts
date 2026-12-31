import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "@effect/vitest";
import { build } from "vite";

it("boots discovery without host URL globals and preserves origin policy", async () => {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      lib: {
        entry: resolve(import.meta.dirname, "fixtures/native-url-runtime.ts"),
        name: "NativeUrlRuntime",
        formats: ["iife"],
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const entry = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .find((output) => output.type === "chunk");
  if (entry === undefined) {
    throw new Error("Missing bundled bootstrap");
  }
  const cases = [
    ["HTTPS://READER.EXAMPLE.COM:443/", "https://reader.example.com"],
    ["http://127.1:8080/", "http://127.0.0.1:8080"],
    ["http://[0:0:0:0:0:0:0:1]:8080", "http://[::1]:8080"],
    ["https://bücher.example", "https://xn--bcher-kva.example"],
    ["http://１２７.０.０.１:8080", "http://127.0.0.1:8080"],
    ["http://127.0.0.2", null],
    ["https://reader.example.com/path", null],
    ["https://reader:secret@example.com", null],
    ["https://reader.example.com?key=secret", null],
    ["https://reader.example.com.", null],
    ["https://example.convex.cloud", null],
  ] satisfies ReadonlyArray<readonly [string, string | null]>;
  const inputs = cases.map(([input]) => input);
  const actual: unknown = runInNewContext(
    `${entry.code}\nJSON.stringify(${JSON.stringify(inputs)}.map(NativeUrlRuntime.origin))`,
    {},
    { timeout: 5000 },
  );
  expect(actual).toBe(JSON.stringify(cases.map(([, expected]) => expected)));
});
