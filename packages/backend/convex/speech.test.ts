/// <reference types="vite/client" />
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  saveTestCredential,
  secondReaderTest,
  TEST_ENCRYPTION_KEY,
} from "../test/owner";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  DEFAULT_SPEECH_VOICE,
  findSpeechVoice,
  resolveSpeechVoice,
  SPEECH_VOICES,
} from "./lib/speechVoices";
import { READER_LIMITS } from "./limits";
import { speechRequestBody } from "./speech";

const modules = import.meta.glob("./**/*.ts");
const OWNER = "default_user";
const READER_KEY = "sk-or-reader-speech-fixture-0001";
const OWNER_KEY = "sk-or-owner-speech-fixture-0002";
const TEXT = "The zebra stands in the grass, and the grass is long.";
const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]).buffer;
const KOKORO = "openrouter:hexgrad/kokoro-82m#af_heart";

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
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("PROVIDER_KEYS_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  // A developer's shell must not supply a key the reader doesn't own
  vi.stubEnv("OPENROUTER_API_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

interface Call {
  url: string;
  headers: Headers;
  body: { input?: string; text?: string; voice?: string };
  at: number;
}
type Step = () => Response;

const audio: Step = () =>
  new Response(MP3, {
    headers: { "content-type": "audio/mpeg", "x-generation-id": "gen-test-1" },
  });
const status =
  (code: number): Step =>
  () =>
    new Response(null, { status: code });
const networkError: Step = () => {
  throw new TypeError("fetch failed");
};

/** Answers each OpenRouter call with the next step; no real provider is called. */
function stubFetch(...steps: Step[]): Call[] {
  const calls: Call[] = [];
  const queue = [...steps];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
        at: Date.now(),
      });
      const step = queue.shift() ?? audio;
      return step();
    }),
  );
  return calls;
}

const realYield = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

async function settled<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const tracked = work.finally(() => {
    done = true;
  });
  tracked.catch(() => {});
  while (!done) {
    if (vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
    else await realYield();
  }
  return work;
}

async function setup() {
  const { t, owner, reader, readerLibraryId } = await secondReaderTest(modules);
  const articleId: Id<"articles"> = await t.run((ctx) =>
    ctx.db.insert("articles", {
      userId: readerLibraryId,
      guid: "g:zebra",
      url: "https://example.com/zebra",
      title: "The Zebra",
      extractionStatus: "extracted",
      createdAt: 0,
      annotationStatus: "skipped",
    }),
  );
  await saveTestCredential(t, readerLibraryId, "openrouter", READER_KEY);
  const clip = (
    args: { text?: string; voice?: string; articleId?: Id<"articles"> } = {},
  ) =>
    settled(
      reader.action(api.speech.clip, {
        articleId: args.articleId ?? articleId,
        text: args.text ?? TEXT,
        ...(args.voice === undefined ? {} : { voice: args.voice }),
      }),
    );
  return { t, owner, reader, readerLibraryId, articleId, clip };
}

describe("speech.sample", () => {
  it("reads a fixed sentence using only the active reader’s approved voice", async () => {
    const { reader, owner } = await setup();
    const calls = stubFetch(audio);
    const bytes = await settled(
      reader.action(api.speech.sample, { voice: KOKORO }),
    );
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(MP3));
    expect(calls[0].headers.get("Authorization")).toBe(`Bearer ${READER_KEY}`);
    expect(calls[0].body.input).toBe(
      "At six, the train pulled out of Johannesburg. ‘Did we leave the window open?’ she asked. He smiled, then turned back to the rain.",
    );
    await expect(
      settled(owner.action(api.speech.sample, { voice: KOKORO })),
    ).rejects.toThrow(COPY.noKey);
    const arbitrary = { voice: KOKORO, text: TEXT };
    await expect(
      settled(reader.action(api.speech.sample, arbitrary)),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("speech.clip", () => {
  it("returns the MP3 bytes and sends the reader's key with the exact body", async () => {
    const { clip } = await setup();
    const calls = stubFetch(audio);

    const bytes = await clip();

    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(MP3));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${READER_KEY}`);
    expect(calls[0].body).toEqual({
      model: "hexgrad/kokoro-82m",
      input: TEXT,
      voice: "af_heart",
      response_format: "mp3",
      provider: { sort: "price", data_collection: "deny" },
    });
  });

  it("logs the generation, size, voice and timings of a clip, never the text or key", async () => {
    const { clip } = await setup();
    stubFetch(audio);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const bytes = await clip();

    expect(log).toHaveBeenCalledWith("Speech clip", {
      generationId: "gen-test-1",
      characters: TEXT.length,
      voice: KOKORO,
      bytes: bytes.byteLength,
      attempts: 1,
      setupMs: expect.any(Number),
      headersMs: expect.any(Number),
      bodyMs: expect.any(Number),
    });
    const logged = JSON.stringify([...log.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(TEXT);
    expect(logged).not.toContain(READER_KEY);
  });

  it("counts a retried request in the clip's log", async () => {
    const { clip } = await setup();
    stubFetch(status(500), audio);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    await clip();

    expect(log).toHaveBeenCalledWith(
      "Speech clip",
      expect.objectContaining({ attempts: 2 }),
    );
  });

  it("accepts text of exactly 2,000 characters and refuses 2,001", async () => {
    const { clip } = await setup();
    const calls = stubFetch(audio, audio);

    await expect(clip({ text: "a".repeat(2000) })).resolves.toBeDefined();
    await expect(clip({ text: "a".repeat(2001) })).rejects.toThrow(
      COPY.unreadable,
    );
    expect(calls).toHaveLength(1);
  });

  it.each(["", "   \n\t"])(
    "refuses empty text (%j) without calling OpenRouter",
    async (text) => {
      const { clip } = await setup();
      const calls = stubFetch(audio);

      await expect(clip({ text })).rejects.toThrow(COPY.unreadable);
      expect(calls).toHaveLength(0);
    },
  );

  it("uses the default voice when none is named", async () => {
    const { clip } = await setup();
    const calls = stubFetch(audio);

    await clip();
    expect(DEFAULT_SPEECH_VOICE).toBe(KOKORO);
    expect(calls[0].body.voice).toBe("af_heart");
  });

  it.each([
    "bm_george",
    // A real Kokoro voice the catalog doesn't offer
    "openrouter:hexgrad/kokoro-82m#am_adam",
    "constructor",
    "__proto__",
    "toString",
  ])("refuses the voice %s without calling OpenRouter", async (voice) => {
    const { clip } = await setup();
    const calls = stubFetch(audio);

    await expect(clip({ voice })).rejects.toThrow(COPY.unknownVoice);
    expect(calls).toHaveLength(0);
  });

  it("refuses another reader's article without calling OpenRouter", async () => {
    const { t, clip } = await setup();
    const ownersArticle: Id<"articles"> = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: OWNER,
        guid: "g:owner",
        url: "https://example.com/owner",
        title: "The Owner's",
        extractionStatus: "extracted",
        createdAt: 0,
        annotationStatus: "skipped",
      }),
    );
    const calls = stubFetch(audio);

    const refused = await clip({ articleId: ownersArticle }).catch(
      (error: unknown) => error,
    );
    // A string ConvexError, so the bar can show it; never the internal message
    expect(refused).toBeInstanceOf(ConvexError);
    expect((refused as ConvexError<string>).data).toBe(COPY.unreadableArticle);
    expect(calls).toHaveLength(0);
  });

  it("refuses without the reader's own OpenRouter key, never another's or the server's", async () => {
    const { t, reader, readerLibraryId } = await secondReaderTest(modules);
    const articleId: Id<"articles"> = await t.run((ctx) =>
      ctx.db.insert("articles", {
        userId: readerLibraryId,
        guid: "g:keyless",
        url: "https://example.com/keyless",
        title: "Keyless",
        extractionStatus: "extracted",
        createdAt: 0,
        annotationStatus: "skipped",
      }),
    );
    // The owner has an OpenRouter key and the reader only an OpenAI one
    await saveTestCredential(t, OWNER, "openrouter", OWNER_KEY);
    await saveTestCredential(
      t,
      readerLibraryId,
      "openai",
      "sk-openai-reader-fixture-0003",
    );
    vi.stubEnv("OPENROUTER_API_KEY", "server-key-fixture-0004");
    const calls = stubFetch(audio);

    await expect(
      settled(reader.action(api.speech.clip, { articleId, text: TEXT })),
    ).rejects.toThrow(COPY.noKey);
    expect(calls).toHaveLength(0);
  });

  it("treats a saved key that won't open as no key", async () => {
    const { t, readerLibraryId, clip } = await setup();
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("providerCredentials")
        .withIndex("by_userId_and_provider", (q) =>
          q.eq("userId", readerLibraryId).eq("provider", "openrouter"),
        )
        .unique();
      if (row)
        await ctx.db.patch("providerCredentials", row._id, {
          ciphertext: "AAAA",
        });
    });
    const calls = stubFetch(audio);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(clip()).rejects.toThrow(COPY.noKey);
    expect(calls).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(
      "Couldn't open the saved OpenRouter key",
    );
  });

  it("an unknown voice spends no budget", async () => {
    const { t, readerLibraryId, clip } = await setup();
    stubFetch(audio);

    await expect(clip({ voice: "nope" })).rejects.toThrow(COPY.unknownVoice);
    const row = await t.run((ctx) =>
      ctx.db
        .query("readerLimits")
        .withIndex("by_userId_and_bucket", (q) =>
          q.eq("userId", readerLibraryId).eq("bucket", "speech"),
        )
        .unique(),
    );
    expect(row).toBeNull();
  });

  it("stops at the speech budget and spends nothing on refused requests first", async () => {
    const { t, readerLibraryId, clip } = await setup();
    // One request left in the window; a bad request must not take it
    await t.run((ctx) =>
      ctx.db.insert("readerLimits", {
        userId: readerLibraryId,
        bucket: "speech",
        startedAt: Date.now(),
        count: READER_LIMITS.speech.max - 1,
      }),
    );
    const calls = stubFetch(audio, audio);

    await expect(clip({ text: "" })).rejects.toThrow(COPY.unreadable);
    await expect(clip()).resolves.toBeDefined();
    await expect(clip()).rejects.toThrow(READER_LIMITS.speech.message);
    expect(calls).toHaveLength(1);
  });

  it("spends one budget unit per call, not per retry", async () => {
    const { t, readerLibraryId, clip } = await setup();
    stubFetch(status(429), status(429), audio);

    await clip();
    const row = await t.run((ctx) =>
      ctx.db
        .query("readerLimits")
        .withIndex("by_userId_and_bucket", (q) =>
          q.eq("userId", readerLibraryId).eq("bucket", "speech"),
        )
        .unique(),
    );
    expect(row?.count).toBe(1);
  });

  it("retries a rate-limited request after 1 s and then 3 s, and succeeds", async () => {
    const { clip } = await setup();
    const calls = stubFetch(status(429), status(429), audio);

    await clip();

    expect(calls).toHaveLength(3);
    expect(calls.map((call) => call.at - calls[0].at)).toEqual([0, 1000, 4000]);
  });

  it("gives up on rate limits after two retries", async () => {
    const { clip } = await setup();
    const calls = stubFetch(status(429), status(429), status(429), audio);

    await expect(clip()).rejects.toThrow(COPY.busy);
    expect(calls).toHaveLength(3);
  });

  it.each([
    ["400", status(400), COPY.unreadable, 1],
    ["401", status(401), COPY.refused, 1],
    ["403", status(403), COPY.refused, 1],
    ["402", status(402), COPY.noCredit, 1],
    ["404 (not a listed status)", status(404), COPY.unreadable, 1],
    ["413", status(413), COPY.unreadable, 1],
    ["422", status(422), COPY.unreadable, 1],
  ])(
    "shows the right sentence for %s and does not retry",
    async (_, step, sentence, calls) => {
      const { clip } = await setup();
      const seen = stubFetch(step, audio);

      await expect(clip()).rejects.toThrow(sentence);
      expect(seen).toHaveLength(calls);
    },
  );

  it("does not retry a refused key", async () => {
    const { clip } = await setup();
    const calls = stubFetch(status(401), audio);

    await expect(clip()).rejects.toThrow(COPY.refused);
    expect(calls).toHaveLength(1);
  });

  it("logs the length and voice of a refused text, not the text", async () => {
    const { clip } = await setup();
    stubFetch(status(400));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(clip()).rejects.toThrow(COPY.unreadable);
    expect(error).toHaveBeenCalledWith("Speech request failed", {
      reason: "status",
      status: 400,
      characters: TEXT.length,
      voice: KOKORO,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain(TEXT);
  });

  it.each([
    [
      "a timeout",
      "timeout",
      () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ],
    ["a network error", "network error", networkError],
  ])("logs %s with its own reason", async (_, reason, failing) => {
    const { clip } = await setup();
    stubFetch(failing, failing);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(clip()).rejects.toThrow(COPY.unanswered);
    expect(error).toHaveBeenCalledWith("Speech request failed", {
      reason,
      status: null,
      characters: TEXT.length,
      voice: KOKORO,
    });
  });

  it.each([
    ["a 500", status(500)],
    ["a network error", networkError],
    [
      "a timeout",
      () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ],
    [
      "an empty body",
      () =>
        new Response(new Uint8Array(0), {
          headers: { "content-type": "audio/mpeg" },
        }),
    ],
    ["a non-audio body", () => Response.json({ error: "bad" })],
  ])(
    "retries %s once at once, then says OpenRouter didn't answer",
    async (_, failing) => {
      const { clip } = await setup();
      const calls = stubFetch(failing, failing);

      await expect(clip()).rejects.toThrow(COPY.unanswered);
      expect(calls).toHaveLength(2);
      expect(calls[1].at).toBe(calls[0].at);
    },
  );

  it("succeeds when the one immediate retry works", async () => {
    const { clip } = await setup();
    const calls = stubFetch(status(500), audio);

    await expect(clip()).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });
});

describe("speechRequestBody", () => {
  it("sends instructions only when the catalog entry takes them", () => {
    const [kokoro] = SPEECH_VOICES;
    expect(kokoro.instructions).toBe(false);
    expect(speechRequestBody(kokoro, TEXT)).not.toHaveProperty("instructions");

    const withInstructions = { ...kokoro, instructions: true };
    expect(speechRequestBody(withInstructions, TEXT)).toHaveProperty(
      "instructions",
    );
  });
});

describe("speech voice catalog", () => {
  it("finds catalog voices by id and misses prototype keys", () => {
    expect(findSpeechVoice(KOKORO)?.voice).toBe("af_heart");
    expect(findSpeechVoice("constructor")).toBeUndefined();
    expect(findSpeechVoice("__proto__")).toBeUndefined();
    expect(findSpeechVoice("hasOwnProperty")).toBeUndefined();
  });
});

describe("linked speech services", () => {
  const key = "voice-only-secret-fixture-9001";
  const baseUrl = "https://speech.example.test/v1";
  const config = { baseUrl, model: "reader/en", voice: "archer" };
  it.each([
    [
      "xai",
      "orion",
      "https://api.x.ai/v1/tts",
      "Bearer",
      {
        text: TEXT,
        voice_id: "orion",
        language: "auto",
        output_format: { codec: "mp3" },
        optimize_streaming_latency: 0,
      },
    ],
    [
      "deepgram",
      "aura-2-draco-en",
      "https://api.deepgram.com/v1/speak?model=aura-2-draco-en&encoding=mp3&mip_opt_out=true",
      "Token",
      { text: TEXT },
    ],
    [
      "deepgram",
      "flux-hendrik-en",
      "https://api.deepgram.com/v2/speak?model=flux-hendrik-en&encoding=mp3&mip_opt_out=true",
      "Token",
      { text: TEXT },
    ],
    [
      "compatible",
      "archer",
      `${baseUrl}/audio/speech`,
      "Bearer",
      {
        input: TEXT,
        model: "reader/en",
        voice: "archer",
        response_format: "mp3",
      },
    ],
  ] as const)(
    "uses only the reader's service for %s %s",
    async (provider, speaker, endpoint, auth, body) => {
      const { t, owner, reader, clip } = await setup();
      const calls = stubFetch();
      vi.stubEnv("SPEECH_COMPATIBLE_BASE_URLS", `${baseUrl}/`);
      vi.stubEnv("SPEECH_APPROVED_PROVIDERS", `xai,deepgram,${baseUrl}`);
      await settled(
        reader.action(api.speechConnections.connect, {
          allowProcessing: true,
          provider,
          key,
          config: provider === "compatible" ? config : undefined,
        }),
      );
      expect(calls[0].body).not.toEqual(body);
      const record = await reader.query(api.speechConnections.list, {});
      expect(record.saved[0]).toMatchObject({ last4: "9001", provider });
      expect(JSON.stringify(record)).not.toContain(key);
      expect((await owner.query(api.speechConnections.list, {})).saved).toEqual(
        [],
      );
      const rows = await t.run((ctx) =>
        ctx.db.query("speechCredentials").collect(),
      );
      expect(JSON.stringify(rows)).not.toContain(key);
      expect(
        (await reader.query(api.providerCredentials.capabilities, {}))
          .providers,
      ).toEqual(["openrouter"]);
      const catalogue = await reader.query(api.userSettings.getSpeechVoice, {});
      const voice = catalogue.voices.find(
        (item) =>
          item.id.startsWith(`${provider}:`) && item.id.endsWith(`#${speaker}`),
      )?.id;
      if (!voice) throw new Error("Missing linked voice");
      await reader.mutation(api.userSettings.setSpeechVoice, { voice });
      await clip({ voice });
      expect(calls[1].url).toBe(endpoint);
      expect(calls[1].headers.get("authorization")).toBe(`${auth} ${key}`);
      expect(calls[1].body).toEqual(body);
      await reader.mutation(api.speechConnections.remove, { provider });
      const disconnected = await reader.query(
        api.userSettings.getSpeechVoice,
        {},
      );
      expect(disconnected.selected).toBe(voice);
      expect(
        disconnected.voices.some((item) => item.id === voice && item.available),
      ).toBe(false);
      await expect(clip({ voice })).rejects.toThrow();
      expect(calls).toHaveLength(2);
    },
  );

  it("follows an explicit edit to the selected compatible voice only", async () => {
    const { reader } = await setup();
    stubFetch();
    vi.stubEnv("SPEECH_COMPATIBLE_BASE_URLS", baseUrl);
    vi.stubEnv("SPEECH_APPROVED_PROVIDERS", `openrouter,${baseUrl}`);
    const connect = (voice: string) =>
      settled(
        reader.action(api.speechConnections.connect, {
          allowProcessing: true,
          provider: "compatible",
          key,
          config: { ...config, voice },
        }),
      );
    await connect("archer");
    const original = await reader.query(api.userSettings.getSpeechVoice, {});
    expect(original.selected).toBe(DEFAULT_SPEECH_VOICE);
    const voice = original.voices.find((item) =>
      item.id.startsWith("compatible:"),
    );
    if (!voice) throw new Error("Missing linked voice");
    await reader.mutation(api.userSettings.setSpeechVoice, { voice: voice.id });
    await connect("singer");
    const changed = await reader.query(api.userSettings.getSpeechVoice, {});
    expect(changed.selected).toMatch(/#singer$/u);
    expect(
      changed.voices.some(
        (item) => item.id === changed.selected && item.available,
      ),
    ).toBe(true);
  });

  it("refuses unapproved readers, hosts and redirects before saving a key", async () => {
    const { reader, owner } = await setup();
    const calls = stubFetch(status(302));
    vi.stubEnv(
      "SPEECH_COMPATIBLE_BASE_URLS",
      "http://unsafe.test,https://a:b@unsafe.test,https://unsafe.test?x=1," +
        baseUrl,
    );
    vi.stubEnv("SPEECH_APPROVED_PROVIDERS", "");
    const args = {
      allowProcessing: true,
      provider: "compatible",
      key,
      config,
    } as const;
    expect((await owner.query(api.speechConnections.list, {})).bases).toEqual([
      baseUrl,
    ]);
    await expect(
      settled(reader.action(api.speechConnections.connect, args)),
    ).rejects.toThrow("isn't available");
    await expect(
      settled(
        owner.action(api.speechConnections.connect, {
          ...args,
          config: { ...config, baseUrl: "https://elsewhere.test" },
        }),
      ),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await expect(
      settled(owner.action(api.speechConnections.connect, args)),
    ).rejects.toThrow();
    expect((await owner.query(api.speechConnections.list, {})).saved).toEqual(
      [],
    );
  });

  it("keeps a first speech connection when another provider becomes available later", async () => {
    const { reader, clip } = await setup();
    const calls = stubFetch();
    vi.stubEnv("SPEECH_APPROVED_PROVIDERS", "deepgram");
    await expect(clip()).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await settled(
      reader.action(api.speechConnections.connect, {
        allowProcessing: true,
        provider: "deepgram",
        key,
      }),
    );
    const before = await reader.query(api.userSettings.getSpeechVoice, {});
    expect(before.selected).toMatch(/^deepgram:/u);
    vi.stubEnv("SPEECH_APPROVED_PROVIDERS", "openrouter,deepgram");
    const after = await reader.query(api.userSettings.getSpeechVoice, {});
    expect(after.selected).toBe(before.selected);
    expect(
      after.voices.some(
        (item) => item.id === DEFAULT_SPEECH_VOICE && item.available,
      ),
    ).toBe(true);
  });

  it("offers Grok and Deepgram on an existing router account without reusing its key elsewhere", async () => {
    const { clip } = await setup();
    const calls = stubFetch();
    await clip({ voice: "openrouter:x-ai/grok-voice-tts-1.0#eve" });
    await clip({ voice: "openrouter:deepgram/aura-2#aura-2-draco-en" });
    for (const call of calls) {
      expect(call.url).toBe("https://openrouter.ai/api/v1/audio/speech");
      expect(call.body).toMatchObject({
        provider: { data_collection: "deny" },
      });
    }
    expect(calls.map((item) => item.body.voice)).toEqual([
      "eve",
      "aura-2-draco-en",
    ]);
  });
});

describe("choosing a voice", () => {
  const EMMA = "openrouter:hexgrad/kokoro-82m#bf_emma";

  it("offers the eight sampled Kokoro voices, defaulting to Heart", async () => {
    const { reader } = await setup();
    const choice = await reader.query(api.userSettings.getSpeechVoice, {});
    expect(choice.selected).toBe(DEFAULT_SPEECH_VOICE);
    expect(
      choice.voices
        .filter((voice) => voice.id.includes("kokoro"))
        .map((voice) => voice.id.split("#")[1]),
    ).toEqual([
      "af_heart",
      "af_bella",
      "am_michael",
      "am_fenrir",
      "bf_emma",
      "bf_isabella",
      "bm_george",
      "bm_fable",
    ]);
  });

  it("keeps each reader's choice to themselves", async () => {
    const { owner, reader } = await setup();
    await reader.mutation(api.userSettings.setSpeechVoice, { voice: EMMA });
    expect(
      (await reader.query(api.userSettings.getSpeechVoice, {})).selected,
    ).toBe(EMMA);
    expect(
      (await owner.query(api.userSettings.getSpeechVoice, {})).selected,
    ).toBe(DEFAULT_SPEECH_VOICE);
  });

  it("refuses a voice outside the catalog and leaves the choice alone", async () => {
    const { reader } = await setup();
    await reader.mutation(api.userSettings.setSpeechVoice, { voice: EMMA });
    await expect(
      reader.mutation(api.userSettings.setSpeechVoice, {
        voice: "openrouter:hexgrad/kokoro-82m#constructor",
      }),
    ).rejects.toThrow(COPY.unknownVoice);
    expect(
      (await reader.query(api.userSettings.getSpeechVoice, {})).selected,
    ).toBe(EMMA);
  });

  it("reads a saved voice that left the catalog as the default", async () => {
    const { t, reader, readerLibraryId } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("userSettings", {
        userId: readerLibraryId,
        speechVoice: "openrouter:retired/model#gone",
        updatedAt: 0,
      }),
    );
    expect(
      (await reader.query(api.userSettings.getSpeechVoice, {})).selected,
    ).toBe(DEFAULT_SPEECH_VOICE);
    expect(resolveSpeechVoice(undefined).id).toBe(DEFAULT_SPEECH_VOICE);
  });

  it("sends the chosen catalog voice to OpenRouter", async () => {
    const { clip } = await setup();
    const calls = stubFetch(audio);
    await clip({ voice: EMMA });
    expect(calls[0].body.voice).toBe("bf_emma");
  });
});
