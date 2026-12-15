import type { PhononTTS } from "phonon-tts";

export const PHONON_PATH = "/phonon/0.8.1-en";
export const LOCAL_VOICES = {
  Maeve: "British English",
  Hugh: "British English",
  Zoey: "American English",
  Miles: "American English",
} as const;
export type LocalVoice = keyof typeof LOCAL_VOICES;
export const localVoiceNames = Object.keys(LOCAL_VOICES).filter(isLocalVoice);
export function isLocalVoice(id: string | null): id is LocalVoice {
  return id !== null && Object.hasOwn(LOCAL_VOICES, id);
}

export const DEFAULT_ENGLISH_VOICE = "Maeve";

const voiceFiles = [
  "index.js",
  "worker.js",
  "client.js",
  "device.js",
  "fetch.js",
  "hub.js",
  "simd.js",
  "stt.js",
  "threads.js",
  "wav.js",
  "wasm/phonon_tts.js",
  "gpu/codec.js",
  "gpu/dispatch.js",
  "gpu/engine.js",
  "gpu/gguf.js",
  "gpu/kernels.js",
  "gpu/lm.js",
  "gpu/support.js",
  "gpu/weights.js",
  "model.q8.gguf",
  "tokenizer.json",
  "config.json",
  ...localVoiceNames.map((name) => `${name}.safetensors`),
];

async function speechEngine() {
  const path = `${PHONON_PATH}/simd.js`;
  const { hasRelaxedSimd } = await import(
    /* turbopackIgnore: true */ /* @vite-ignore */ path
  );
  return hasRelaxedSimd()
    ? "wasm/phonon_tts_bg.wasm"
    : "wasm/phonon_tts_simd_bg.wasm";
}

async function storedVoiceFiles() {
  try {
    if (!navigator.serviceWorker?.controller) return null;
    const cache = await caches.open("marginalia-assets-v2");
    const paths = new Set(
      (await cache.keys()).map((key) => new URL(key.url).pathname),
    );
    return (file: string) => paths.has(`${PHONON_PATH}/${file}`);
  } catch {
    return null;
  }
}

export async function hasEnglishVoiceFiles() {
  const stored = await storedVoiceFiles();
  if (!stored || !voiceFiles.every(stored)) return false;
  try {
    return stored(await speechEngine());
  } catch {
    return false;
  }
}

export const LOCAL_VOICE_KEY = "marginalia.englishVoice";

export function readLocalVoice(): LocalVoice | null {
  try {
    const selected = window.localStorage.getItem(LOCAL_VOICE_KEY);
    return isLocalVoice(selected) ? selected : null;
  } catch {
    return null;
  }
}

export function saveLocalVoice(voice: LocalVoice | null) {
  try {
    if (voice) window.localStorage.setItem(LOCAL_VOICE_KEY, voice);
    else window.localStorage.removeItem(LOCAL_VOICE_KEY);
  } catch {
    return;
  }
}

let runtime: Promise<PhononTTS> | undefined;
let busy = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
let progress: number | null = null;
const listeners = new Set<() => void>();

export function onVoiceProgress(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function voiceProgress() {
  return progress;
}

function update(value: number | null) {
  if (progress === value) return;
  progress = value;
  for (const notify of listeners) notify();
}

async function load() {
  update(0);
  const path = `${PHONON_PATH}/index.js`;
  const engine: typeof import("phonon-tts") = await import(
    /* turbopackIgnore: true */ /* @vite-ignore */ path
  );
  return engine.PhononTTS.load({
    lang: "en",
    threads: 1,
    device: "cpu",
    cache: !navigator.serviceWorker?.controller,
    model: {
      weights: { q8: `${PHONON_PATH}/model.q8.gguf` },
      tokenizer: `${PHONON_PATH}/tokenizer.json`,
      config: `${PHONON_PATH}/config.json`,
      voices: Object.fromEntries(
        localVoiceNames.map((name) => [
          name,
          `${PHONON_PATH}/${name}.safetensors`,
        ]),
      ),
    },
    voices: localVoiceNames,
    onProgress: ({ file, loaded, total }) => {
      if (file === "weights" && total)
        update(Math.round((100 * loaded) / total));
    },
  });
}

async function withEngine<T>(use: (engine: PhononTTS) => Promise<T>) {
  clearTimeout(idle);
  busy++;
  try {
    runtime ??= load()
      .catch((error) => {
        runtime = undefined;
        throw error;
      })
      .finally(() => update(null));
    return await use(await runtime);
  } finally {
    if (--busy === 0 && runtime) {
      idle = setTimeout(() => {
        void runtime?.then((engine) => engine.dispose());
        runtime = undefined;
      }, 120_000);
    }
  }
}

async function saveMissingVoiceFiles() {
  const stored = await storedVoiceFiles();
  if (!stored) return false;
  if (progress !== null || (!runtime && !stored("model.q8.gguf"))) {
    return withEngine(hasEnglishVoiceFiles);
  }
  update(100);
  try {
    const missing = [...voiceFiles, await speechEngine()].filter(
      (file) => !stored(file),
    );
    const results = await Promise.allSettled(
      missing.map(async (file) => {
        const response = await fetch(`${PHONON_PATH}/${file}`);
        await response.body?.cancel();
        if (!response.ok) throw new Error("Voice file unavailable");
      }),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return await hasEnglishVoiceFiles();
  } finally {
    update(null);
  }
}

let download: Promise<boolean> | undefined;

export function downloadEnglishVoices() {
  download ??= saveMissingVoiceFiles().finally(() => {
    download = undefined;
  });
  return download;
}

export async function localSpeech(
  text: string,
  voice: LocalVoice,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return withEngine(async (engine) => {
    signal.throwIfAborted();
    const audio = await engine.synthWav(text, { voice, signal });
    signal.throwIfAborted();
    if (audio.size <= 44) throw new Error("Empty narration");
    return audio;
  });
}
