import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./functions";
import { VOICE_SAMPLE } from "./lib/narration";
import { cleanProviderKey, encryptProviderKey } from "./lib/providerKeys";
import { settingsRow } from "./lib/readerAI";
import {
  compatibleBases,
  compatibleVoice,
  type DirectSpeechProvider,
  directCredentials,
  readerVoices,
  SPEECH_VOICES,
  serviceFor,
  speechAllowed,
} from "./lib/speechVoices";
import { requireReaderLimit } from "./limits";
import { synthesize } from "./speech";

const direct = v.union(
  v.literal("xai"),
  v.literal("deepgram"),
  v.literal("compatible"),
);
const config = v.optional(
  v.object({ baseUrl: v.string(), model: v.string(), voice: v.string() }),
);
const providerFields = { provider: direct, config };
const unavailable = "That speech service isn't available for this reader.";

export const list = query({
  args: {},
  returns: v.object({
    providers: v.array(direct),
    bases: v.array(v.string()),
    saved: v.array(v.object({ ...providerFields, last4: v.string() })),
  }),
  handler: async (ctx) => {
    const bases = compatibleBases().filter((baseUrl) =>
      speechAllowed(ctx.readerId, "compatible", {
        baseUrl,
        model: "",
        voice: "",
      }),
    );
    const providers: DirectSpeechProvider[] = (
      ["xai", "deepgram"] as const
    ).filter((p) => speechAllowed(ctx.readerId, p));
    if (bases.length) providers.push("compatible");
    const credentials = await directCredentials(ctx, ctx.readerId);
    return {
      providers,
      bases,
      saved: credentials.map(({ provider, config, last4 }) => ({
        provider,
        config,
        last4,
      })),
    };
  },
});

export const sealed = internalQuery({
  args: {
    userId: v.string(),
    provider: v.union(direct, v.literal("openrouter")),
  },
  returns: v.union(
    v.object({ ciphertext: v.string(), iv: v.string(), config }),
    v.null(),
  ),
  handler: async (ctx, { userId, provider }) => {
    if (provider === "openrouter") {
      if (!speechAllowed(userId, provider)) return null;
      const row = await ctx.db
        .query("providerCredentials")
        .withIndex("by_userId_and_provider", (q) =>
          q.eq("userId", userId).eq("provider", provider),
        )
        .unique();
      return row?.readingAllowedAt !== undefined
        ? { ciphertext: row.ciphertext, iv: row.iv }
        : null;
    }
    const row = await ctx.db
      .query("speechCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", userId).eq("provider", provider),
      )
      .unique();
    if (!row || !speechAllowed(userId, provider, row.config)) return null;
    return { ciphertext: row.ciphertext, iv: row.iv, config: row.config };
  },
});

export const store = internalMutation({
  args: {
    userId: v.string(),
    ...providerFields,
    ciphertext: v.string(),
    iv: v.string(),
    last4: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!speechAllowed(args.userId, args.provider, args.config))
      throw new ConvexError(unavailable);
    const current = await ctx.db
      .query("speechCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", args.userId).eq("provider", args.provider),
      )
      .unique();
    const data = { ...args, updatedAt: Date.now() };
    const settings = await settingsRow(ctx, args.userId);
    const selected = settings?.speechVoice;
    if (!selected || (args.config && selected.startsWith("compatible:"))) {
      const before = await readerVoices(ctx, args.userId);
      const defaultVoice = before.voices.find(
        (item) => item.available && item.id === before.selected,
      );
      const voice =
        selected && args.config
          ? compatibleVoice(args.config).id
          : (defaultVoice?.id ??
            (args.config
              ? compatibleVoice(args.config).id
              : SPEECH_VOICES.find((item) => item.provider === args.provider)
                  ?.id));
      if (!voice) throw new ConvexError(unavailable);
      const patch = { speechVoice: voice, updatedAt: data.updatedAt };
      if (settings) await ctx.db.patch("userSettings", settings._id, patch);
      else
        await ctx.db.insert("userSettings", { userId: args.userId, ...patch });
    }
    if (current) await ctx.db.replace("speechCredentials", current._id, data);
    else await ctx.db.insert("speechCredentials", data);
    return null;
  },
});

export const connect = action({
  args: {
    ...providerFields,
    key: v.string(),
    allowProcessing: v.literal(true),
  },
  returns: v.bytes(),
  handler: async (ctx, { provider, config, key }): Promise<ArrayBuffer> => {
    const userId = ctx.readerId;
    if (
      (provider === "compatible") !== Boolean(config) ||
      !speechAllowed(userId, provider, config)
    )
      throw new ConvexError(unavailable);
    if (
      config &&
      ![config.model, config.voice].every((s) =>
        /^[\w.][\w./:@-]{0,127}$/u.test(s),
      )
    ) {
      throw new ConvexError(
        "Enter the model and voice IDs from your speech service.",
      );
    }
    const voice = config
      ? compatibleVoice(config)
      : SPEECH_VOICES.find((v) => v.provider === provider);
    if (!voice) throw new ConvexError(unavailable);
    const plain = cleanProviderKey(key);
    await requireReaderLimit(ctx, userId, "providerKeySave");
    const sealed = await encryptProviderKey(plain, userId, serviceFor(voice));
    const { audio } = await synthesize(plain, voice, VOICE_SAMPLE);
    await ctx.runMutation(internal.speechConnections.store, {
      userId,
      provider,
      config,
      ...sealed,
      last4: plain.slice(-4),
    });
    return audio;
  },
});

export const remove = mutation({
  args: { provider: direct },
  returns: v.null(),
  handler: async (ctx, { provider }) => {
    const row = await ctx.db
      .query("speechCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", ctx.readerId).eq("provider", provider),
      )
      .unique();
    if (row) await ctx.db.delete("speechCredentials", row._id);
    return null;
  },
});
