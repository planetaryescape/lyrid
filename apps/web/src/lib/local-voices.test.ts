import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  downloadEnglishVoices,
  hasEnglishVoiceFiles,
  localVoiceNames,
  PHONON_PATH,
  voiceProgress,
} from "./local-voices";

const relaxedSimd = vi.hoisted(() => vi.fn(() => false));
vi.mock("/phonon/0.8.1-en/simd.js", () => ({ hasRelaxedSimd: relaxedSimd }));

afterEach(() => {
  relaxedSimd.mockReset();
  vi.unstubAllGlobals();
});

function storedVoices() {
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
  return files;
}

it("repairs only the missing voice and checks that the browser saved it", async () => {
  const files = storedVoices();
  const name = "Hugh.safetensors";
  files.delete(name);
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("out of storage"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementationOnce(async () => {
      files.add(name);
      return new Response("saved");
    });
  vi.stubGlobal("fetch", request);
  expect(await downloadEnglishVoices()).toBe(false);
  await expect(downloadEnglishVoices()).rejects.toThrow(
    "Voice file unavailable",
  );
  expect(voiceProgress()).toBeNull();
  const first = downloadEnglishVoices();
  const second = downloadEnglishVoices();
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(await downloadEnglishVoices()).toBe(true);
  expect(request.mock.calls).toEqual(Array(3).fill([`${PHONON_PATH}/${name}`]));
  expect(voiceProgress()).toBeNull();
});

it("refreshes just the speech engine after a browser gains relaxed SIMD", async () => {
  const files = storedVoices();
  relaxedSimd.mockReturnValue(true);
  expect(await hasEnglishVoiceFiles()).toBe(false);
  const module = "wasm/phonon_tts_bg.wasm";
  const fetch = vi.fn(async () => {
    files.add(module);
    return new Response("saved");
  });
  vi.stubGlobal("fetch", fetch);
  expect(await downloadEnglishVoices()).toBe(true);
  expect(fetch.mock.calls).toEqual([[`${PHONON_PATH}/${module}`]]);
});

it("requires the offline voice's whole module tree after a browser restart", async () => {
  const files = storedVoices();
  expect(await hasEnglishVoiceFiles()).toBe(true);
  for (const name of [...files]) {
    files.delete(name);
    expect(await hasEnglishVoiceFiles(), name).toBe(false);
    files.add(name);
  }
  files.delete("wasm/phonon_tts_simd_bg.wasm");
  files.add("wasm/phonon_tts_bg.wasm");
  expect(await hasEnglishVoiceFiles()).toBe(false);
  relaxedSimd.mockReturnValue(true);
  expect(await hasEnglishVoiceFiles()).toBe(true);
  vi.stubGlobal("navigator", { serviceWorker: {} });
  expect(await hasEnglishVoiceFiles()).toBe(false);
});
