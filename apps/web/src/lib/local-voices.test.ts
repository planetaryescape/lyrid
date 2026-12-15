import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  hasEnglishVoiceFiles,
  localVoiceNames,
  PHONON_PATH,
} from "./local-voices";

afterEach(() => vi.unstubAllGlobals());

it("requires the offline voice's whole module tree after a browser restart", async () => {
  const engine = dirname(fileURLToPath(import.meta.resolve("phonon-tts")));
  const scripts = readdirSync(engine, {
    recursive: true,
    encoding: "utf8",
  }).filter(
    (path) => path.endsWith(".js") && !path.startsWith("wasm-threads/"),
  );
  const files = new Set([
    ...scripts,
    "model.q8.gguf",
    "tokenizer.json",
    "config.json",
    ...localVoiceNames.map((name) => `${name}.safetensors`),
    "wasm/phonon_tts_simd_bg.wasm",
  ]);
  const keys = async () =>
    Array.from(files, (path) => ({
      url: `https://reader.example${PHONON_PATH}/${path}`,
    }));
  vi.stubGlobal("navigator", { serviceWorker: { controller: {} } });
  vi.stubGlobal("caches", { open: async () => ({ keys }) });
  expect(await hasEnglishVoiceFiles()).toBe(true);
  for (const name of [...files]) {
    files.delete(name);
    expect(await hasEnglishVoiceFiles(), name).toBe(false);
    files.add(name);
  }
  files.delete("wasm/phonon_tts_simd_bg.wasm");
  files.add("wasm/phonon_tts_bg.wasm");
  expect(await hasEnglishVoiceFiles()).toBe(true);
  vi.stubGlobal("navigator", { serviceWorker: {} });
  expect(await hasEnglishVoiceFiles()).toBe(false);
});
