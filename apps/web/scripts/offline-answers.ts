import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANSWER_PATH } from "../src/lib/answer-files";

const root = fileURLToPath(new URL(`../public${ANSWER_PATH}`, import.meta.url));
const engine = dirname(
  fileURLToPath(import.meta.resolve("@litert-lm/core/package.json")),
);
const hashes = dirname(
  fileURLToPath(import.meta.resolve("@noble/hashes/sha2.js")),
);

await mkdir(root, { recursive: true });
execFileSync(
  process.execPath,
  [
    "build",
    "src/lib/answer-worker.ts",
    "--target=browser",
    "--format=iife",
    "--minify",
    "--outfile",
    join(root, "worker.js"),
  ],
  { stdio: "inherit" },
);
await cp(join(engine, "wasm"), root, { recursive: true });
const apache = await readFile(
  new URL("../../../LICENSE-APACHE", import.meta.url),
  "utf8",
);
const mit = await readFile(join(hashes, "LICENSE"), "utf8");
await writeFile(
  join(root, "notices.txt"),
  [
    "LiteRT-LM for Web and @litertjs/utils · Copyright 2025–2026 Google LLC",
    "https://github.com/google-ai-edge/LiteRT-LM",
    "Marginalia bundles and minifies the JavaScript worker.",
    "Optional download: Gemma 4 E2B IT · Google",
    "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm",
    apache,
    "@noble/hashes",
    mit,
  ].join("\n"),
);
