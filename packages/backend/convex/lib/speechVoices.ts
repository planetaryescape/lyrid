import type { QueryCtx } from "../_generated/server";
import { DEFAULT_USER_ID } from "./constants";
import { providerAllowed } from "./providerAccess";
import type { SealedService } from "./providerKeys";

export const SPEECH_SERVICES = {
  openrouter: "OpenRouter",
  xai: "xAI",
  deepgram: "Deepgram",
  compatible: "OpenAI-compatible",
} as const;

export type SpeechProvider = keyof typeof SPEECH_SERVICES;
export type DirectSpeechProvider = Exclude<SpeechProvider, "openrouter">;
export type CompatibleVoice = { baseUrl: string; model: string; voice: string };

export interface SpeechVoice {
  id: string;
  provider: SpeechProvider;
  model: string;
  voice: string;
  name: string;
  character: string;
  centsPerHour: number | null;
  instructions: boolean;
  maxChars: number;
  baseUrl?: string;
}

// Kokoro's voice IDs start with the accent (a American, b British) and the
// speaker (f, m), which is all `character` says until someone describes each
// by ear. Every Kokoro voice costs the same.
const kokoro = (voice: string, name: string, character: string) => ({
  provider: "openrouter" as const,
  id: `openrouter:hexgrad/kokoro-82m#${voice}`,
  model: "hexgrad/kokoro-82m",
  voice,
  name: `Kokoro · ${name}`,
  character,
  centsPerHour: 5,
  instructions: false,
  maxChars: 2000,
});

function voice(
  provider: SpeechProvider,
  model: string,
  voice: string,
  name: string,
  character: string,
  centsPerHour: number | null,
): SpeechVoice {
  return {
    id: `${provider}:${model}#${voice}`,
    provider,
    model,
    voice,
    name,
    character,
    centsPerHour,
    instructions: false,
    maxChars: 2000,
  };
}

function grok(provider: "openrouter" | "xai") {
  const model = "x-ai/grok-voice-tts-1.0";
  return [
    voice(provider, model, "eve", "Grok · Eve", "British woman", 81),
    voice(provider, model, "leo", "Grok · Leo", "British man", 81),
  ];
}

function deepgram(provider: "openrouter" | "deepgram") {
  return [
    voice(
      provider,
      "deepgram/aura-2",
      "aura-2-draco-en",
      "Aura · Draco",
      "British baritone",
      162,
    ),
    voice(
      provider,
      "deepgram/aura-2",
      "aura-2-athena-en",
      "Aura · Athena",
      "Calm American woman",
      162,
    ),
    voice(
      provider,
      "deepgram/flux-tts",
      "flux-hendrik-en",
      "Flux · Hendrik",
      "South African English",
      243,
    ),
    voice(
      provider,
      "deepgram/flux-tts",
      "flux-elmarie-en",
      "Flux · Elmarie",
      "English with an Afrikaans accent",
      243,
    ),
  ];
}

export function compatibleVoice(config: CompatibleVoice): SpeechVoice {
  const { baseUrl, model, voice: speaker } = config;
  return {
    ...voice("compatible", model, speaker, speaker, model, null),
    id: `compatible:${encodeURIComponent(baseUrl)}/${encodeURIComponent(model)}#${encodeURIComponent(speaker)}`,
    baseUrl,
  };
}

export const SPEECH_VOICES: readonly SpeechVoice[] = [
  kokoro("af_heart", "Heart", "American woman"),
  kokoro("af_bella", "Bella", "American woman"),
  kokoro("am_michael", "Michael", "American man"),
  kokoro("am_fenrir", "Fenrir", "American man"),
  kokoro("bf_emma", "Emma", "British woman"),
  kokoro("bf_isabella", "Isabella", "British woman"),
  kokoro("bm_george", "George", "British man"),
  kokoro("bm_fable", "Fable", "British man"),
  ...grok("openrouter"),
  ...deepgram("openrouter"),
  voice(
    "xai",
    "x-ai/grok-voice-tts-1.0",
    "orion",
    "Grok · Orion",
    "Audiobook narrator",
    81,
  ),
  voice(
    "xai",
    "x-ai/grok-voice-tts-1.0",
    "lux",
    "Grok · Lux",
    "Calm and measured",
    81,
  ),
  ...grok("xai"),
  ...deepgram("deepgram"),
];

export const DEFAULT_SPEECH_VOICE = "openrouter:hexgrad/kokoro-82m#af_heart";

// A Map, not an object: a lookup by "constructor" or "__proto__" must miss
const VOICES_BY_ID = new Map(SPEECH_VOICES.map((voice) => [voice.id, voice]));

export function findSpeechVoice(id: string): SpeechVoice | undefined {
  return VOICES_BY_ID.get(id);
}

export function resolveSpeechVoice(id: string | undefined): SpeechVoice {
  return (id && findSpeechVoice(id)) || SPEECH_VOICES[0];
}

export function compatibleBases(): string[] {
  const bases = new Set<string>();
  for (const entry of process.env.SPEECH_COMPATIBLE_BASE_URLS?.split(",") ??
    []) {
    try {
      const url = new URL(entry.trim());
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        continue;
      bases.add(url.href.replace(/\/+$/, ""));
    } catch {}
  }
  return Array.from(bases);
}

export function speechAllowed(
  userId: string,
  provider: SpeechProvider,
  config?: CompatibleVoice,
) {
  if (
    provider === "compatible" &&
    (!config || !compatibleBases().includes(config.baseUrl))
  )
    return false;
  if (provider === "openrouter" && !providerAllowed(userId, provider))
    return false;
  return (
    userId === DEFAULT_USER_ID ||
    Boolean(
      process.env.SPEECH_APPROVED_PROVIDERS?.split(",").some(
        (entry) => entry.trim() === (config?.baseUrl ?? provider),
      ),
    )
  );
}

export async function directCredentials(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
) {
  return ctx.db
    .query("speechCredentials")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))
    .take(3);
}

export function serviceFor(voice: SpeechVoice): SealedService {
  return voice.provider === "compatible"
    ? `speech:${voice.baseUrl}`
    : voice.provider;
}

export async function readerVoices(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  saved?: string,
) {
  const [router, direct] = await Promise.all([
    ctx.db
      .query("providerCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", userId).eq("provider", "openrouter"),
      )
      .unique(),
    directCredentials(ctx, userId),
  ]);
  const active = new Set<SpeechProvider>();
  if (
    router?.readingAllowedAt !== undefined &&
    speechAllowed(userId, "openrouter")
  )
    active.add("openrouter");
  for (const key of direct) {
    if (speechAllowed(userId, key.provider, key.config))
      active.add(key.provider);
  }
  const config = direct.find((item) => item.provider === "compatible")?.config;
  const catalogue = [
    ...SPEECH_VOICES,
    ...(config ? [compatibleVoice(config)] : []),
  ];
  const selected =
    saved && (findSpeechVoice(saved) || saved.startsWith("compatible:"))
      ? saved
      : (catalogue.find((item) => active.has(item.provider))?.id ??
        DEFAULT_SPEECH_VOICE);
  const voices = catalogue
    .filter((item) => active.has(item.provider) || item.id === selected)
    .map(({ id, name, character, provider, centsPerHour }) => ({
      id,
      name,
      character,
      provider: SPEECH_SERVICES[provider],
      centsPerHour,
      available: active.has(provider),
    }));
  return { selected, voices };
}
