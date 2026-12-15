import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { requireArticle } from "./access";
import { type ActionCtx, action, internalQuery } from "./functions";
import { VOICE_SAMPLE } from "./lib/narration";
import { decryptProviderKey } from "./lib/providerKeys";
import {
  compatibleVoice,
  DEFAULT_SPEECH_VOICE,
  findSpeechVoice,
  SPEECH_SERVICES,
  type SpeechVoice,
  serviceFor,
} from "./lib/speechVoices";
import { requireReaderLimit } from "./limits";

const TIMEOUT_MS = 30_000;
const MAX_CHARS = 2000;
// Waits before the second and third try of a rate-limited request
const BUSY_RETRY_DELAYS_MS = [1_000, 3_000];

const NARRATOR_INSTRUCTIONS =
  "Read the text exactly as written, word for word, as a calm, attentive narrator reading an essay aloud. Do not add, skip or rephrase anything.";

const COPY = {
  noKey:
    "Check your OpenRouter connection in Your account or choose another voice.",
  unreadable: "The voice couldn't read this paragraph.",
  unreadableArticle: "The voice couldn't read this article.",
  unknownVoice: "That voice isn't available.",
  refused: "Your OpenRouter key was refused. Check it in Your account.",
  noCredit: "Your OpenRouter credit has run out.",
  busy: "The voice stopped: OpenRouter is busy. Try again in a moment.",
  unanswered: "The voice stopped: OpenRouter didn't answer.",
} as const;

/** "backoff" waits and retries, "immediate" retries once at once, "none" stops. */
type Retry = "backoff" | "immediate" | "none";
interface Failure {
  sentence: string;
  retry: Retry;
}
/** Where an attempt's time went: waiting for the response, then reading the audio. */
interface Timing {
  headersMs: number;
  bodyMs: number;
}
type Attempt =
  | {
      ok: true;
      audio: ArrayBuffer;
      generationId: string | null;
      timing: Timing;
    }
  | ({ ok: false } & Failure);

const NO_ANSWER: Failure = { sentence: COPY.unanswered, retry: "immediate" };

function failureForStatus(status: number): Failure {
  if (status === 401 || status === 403)
    return { sentence: COPY.refused, retry: "none" };
  if (status === 402) return { sentence: COPY.noCredit, retry: "none" };
  if (status === 429) return { sentence: COPY.busy, retry: "backoff" };
  // A 5xx is the provider's failure and worth one more try. Any other refusal
  // (400, 404, 413, 422 and the like) is about the request, so it reads as the
  // paragraph and is not retried.
  if (status >= 500) return { sentence: COPY.unanswered, retry: "immediate" };
  return { sentence: COPY.unreadable, retry: "none" };
}

export function speechRequestBody(voice: SpeechVoice, input: string) {
  if (voice.provider === "xai") {
    return {
      text: input,
      voice_id: voice.voice,
      language: "auto",
      output_format: { codec: "mp3" },
      optimize_streaming_latency: 0,
    };
  }
  if (voice.provider === "deepgram") return { text: input };
  const body = {
    model: voice.model,
    input,
    voice: voice.voice,
    response_format: "mp3",
  };
  const narrated = voice.instructions
    ? { ...body, instructions: NARRATOR_INSTRUCTIONS }
    : body;
  if (voice.provider !== "openrouter") return narrated;
  return {
    ...narrated,
    provider: { sort: "price", data_collection: "deny" },
  };
}

function endpoint(voice: SpeechVoice) {
  switch (voice.provider) {
    case "openrouter":
      return "https://openrouter.ai/api/v1/audio/speech";
    case "xai":
      return "https://api.x.ai/v1/tts";
    case "deepgram": {
      const version = voice.model === "deepgram/flux-tts" ? "v2" : "v1";
      const query = new URLSearchParams({
        model: voice.voice,
        encoding: "mp3",
        mip_opt_out: "true",
      });
      return `https://api.deepgram.com/${version}/speak?${query}`;
    }
    case "compatible":
      return `${voice.baseUrl}/audio/speech`;
  }
}

function loggedVoice(voice: SpeechVoice) {
  return voice.provider === "compatible" ? voice.provider : voice.id;
}

async function attemptRequest(
  apiKey: string,
  voice: SpeechVoice,
  input: string,
): Promise<Attempt> {
  const fail = (reason: string, status: number | null, failure: Failure) => {
    // Never the text or the key: only the size, the voice and what went wrong
    console.error("Speech request failed", {
      reason,
      status,
      characters: input.length,
      voice: loggedVoice(voice),
    });
    return {
      ok: false as const,
      ...failure,
      sentence: failure.sentence.replaceAll(
        "OpenRouter",
        SPEECH_SERVICES[voice.provider],
      ),
    };
  };

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(endpoint(voice), {
      redirect: "error",
      method: "POST",
      headers: {
        Authorization: `${voice.provider === "deepgram" ? "Token" : "Bearer"} ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(speechRequestBody(voice, input)),
      // Each attempt gets its own 30 seconds
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const reason =
      error instanceof DOMException && error.name === "TimeoutError"
        ? "timeout"
        : "network error";
    return fail(reason, null, NO_ANSWER);
  }
  const headersMs = Date.now() - started;
  if (!response.ok)
    return fail("status", response.status, failureForStatus(response.status));

  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (
      !/^(?:audio\/(?:mpeg|mp3)|application\/octet-stream)\b/i.test(
        contentType,
      ) ||
      Number(response.headers.get("content-length")) > 8_000_000
    ) {
      await response.body?.cancel();
      return fail("not audio", response.status, NO_ANSWER);
    }
    const audio = await response.arrayBuffer();
    const bytes = new Uint8Array(audio);
    const tagged = bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51;
    const frame = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
    if (
      audio.byteLength < 4 ||
      audio.byteLength > 8_000_000 ||
      (!tagged && !frame)
    )
      return fail("not audio", response.status, NO_ANSWER);
    return {
      ok: true,
      audio,
      generationId:
        voice.provider === "openrouter"
          ? response.headers.get("x-generation-id")
          : null,
      timing: { headersMs, bodyMs: Date.now() - started - headersMs },
    };
  } catch {
    // The body was cut off, or the timeout fired while it was still arriving
    return fail("body unreadable", response.status, NO_ANSWER);
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retries within each failure's own allowance, then throws its sentence. */
export async function synthesize(
  apiKey: string,
  voice: SpeechVoice,
  input: string,
): Promise<{
  audio: ArrayBuffer;
  generationId: string | null;
  timing: Timing;
  attempts: number;
}> {
  let busyRetries = 0;
  let immediateRetries = 0;
  for (let attempts = 1; ; attempts++) {
    const attempt = await attemptRequest(apiKey, voice, input);
    if (attempt.ok) return { ...attempt, attempts };
    if (
      attempt.retry === "backoff" &&
      busyRetries < BUSY_RETRY_DELAYS_MS.length
    ) {
      await sleep(BUSY_RETRY_DELAYS_MS[busyRetries]);
      busyRetries++;
      continue;
    }
    if (attempt.retry === "immediate" && immediateRetries < 1) {
      immediateRetries++;
      continue;
    }
    throw new ConvexError(attempt.sentence);
  }
}

/** Throws requireArticle's error unless the article is this reader's. */
export const assertArticle = internalQuery({
  args: { articleId: v.id("articles"), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireArticle(ctx, args.articleId, args.userId);
    return null;
  },
});

// Order matters: a bad request fails before it spends budget or opens a key
export const clip = action({
  args: {
    articleId: v.id("articles"),
    text: v.string(),
    voice: v.optional(v.string()),
  },
  returns: v.bytes(),
  handler: async (ctx, args): Promise<ArrayBuffer> => {
    const started = Date.now();
    // requireArticle throws a plain Error, which would reach the reader as no
    // sentence at all; ownership still comes first, before any spend
    try {
      await ctx.runQuery(internal.speech.assertArticle, {
        articleId: args.articleId,
        userId: ctx.readerId,
      });
    } catch {
      throw new ConvexError(COPY.unreadableArticle);
    }
    if (args.text.trim() === "" || args.text.length > MAX_CHARS)
      throw new ConvexError(COPY.unreadable);
    return renderSpeech(ctx, args, started);
  },
});

export const sample = action({
  args: { voice: v.string() },
  returns: v.bytes(),
  handler: async (ctx, { voice }): Promise<ArrayBuffer> =>
    renderSpeech(
      ctx,
      {
        voice,
        text: VOICE_SAMPLE,
      },
      Date.now(),
    ),
});

async function renderSpeech(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation"> & { readerId: string },
  args: { voice?: string; text: string },
  started: number,
): Promise<ArrayBuffer> {
  const requested = args.voice ?? DEFAULT_SPEECH_VOICE;
  const listed = findSpeechVoice(requested);
  const provider =
    listed?.provider ??
    (requested.startsWith("compatible:") ? "compatible" : null);
  if (!provider) throw new ConvexError(COPY.unknownVoice);
  const sealed = await ctx.runQuery(internal.speechConnections.sealed, {
    userId: ctx.readerId,
    provider,
  });
  const voice = sealed?.config ? compatibleVoice(sealed.config) : listed;
  if (!voice || voice.id !== requested || args.text.length > voice.maxChars)
    throw new ConvexError(COPY.unknownVoice);
  const noKey =
    provider === "openrouter"
      ? COPY.noKey
      : `Connect ${SPEECH_SERVICES[provider]} in Your account or choose another voice.`;
  if (!sealed) throw new ConvexError(noKey);
  await requireReaderLimit(ctx, ctx.readerId, "speech");
  let apiKey: string;
  try {
    apiKey = await decryptProviderKey({
      userId: ctx.readerId,
      provider: serviceFor(voice),
      ciphertext: sealed.ciphertext,
      iv: sealed.iv,
    });
  } catch {
    console.error(`Couldn't open the saved ${SPEECH_SERVICES[provider]} key`);
    throw new ConvexError(noKey);
  }
  const setupMs = Date.now() - started;
  const { audio, generationId, timing, attempts } = await synthesize(
    apiKey,
    voice,
    args.text,
  );
  console.log("Speech clip", {
    generationId,
    characters: args.text.length,
    voice: loggedVoice(voice),
    bytes: audio.byteLength,
    attempts,
    setupMs,
    ...timing,
  });
  return audio;
}
