import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { resumeBooks } from "./bookIndex";
import { startCatchUp } from "./catchUp";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./functions";
import { chatGPTAllowed, providerAllowed } from "./lib/providerAccess";
import {
  cleanProviderKey,
  encryptProviderKey,
  validateProviderKey,
} from "./lib/providerKeys";
import { embeddingProvider, PROVIDERS } from "./lib/providers";
import {
  readerProviders,
  readingPlan,
  savedCredentials,
  savedModelChoices,
  storedCredentials,
} from "./lib/readerAI";
import { requireReaderLimit } from "./limits";

const provider = v.union(
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("anthropic"),
);

/** What the browser may know about saved keys: never the key or its ciphertext. */
export const list = query({
  args: {},
  returns: v.array(
    v.object({
      provider,
      last4: v.string(),
      validatedAt: v.number(),
      needsPermission: v.optional(v.literal(true)),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx) =>
    (await storedCredentials(ctx, ctx.readerId)).map((row) => ({
      provider: row.provider,
      last4: row.last4,
      validatedAt: row.validatedAt,
      needsPermission:
        row.readingAllowedAt === undefined ? (true as const) : undefined,
      updatedAt: row.updatedAt,
    })),
});

export const capabilities = query({
  args: {},
  returns: v.object({
    text: v.boolean(),
    embeddings: v.boolean(),
    unavailable: v.optional(v.array(provider)),
    providers: v.array(v.union(provider, v.literal("chatgpt"))),
    // Present only when the server offers Sign in with ChatGPT
    chatgptAvailable: v.optional(v.literal(true)),
  }),
  handler: async (ctx) => {
    const { providers } = await readerProviders(ctx, ctx.readerId);
    const unavailable = PROVIDERS.filter(
      (provider) => !providerAllowed(ctx.readerId, provider),
    );
    return {
      text: providers.length > 0,
      embeddings: embeddingProvider(providers) !== null,
      providers,
      unavailable: unavailable.length ? unavailable : undefined,
      chatgptAvailable: chatGPTAllowed(ctx.readerId)
        ? (true as const)
        : undefined,
    };
  },
});

export const save = action({
  args: { provider, apiKey: v.string(), allowProcessing: v.literal(true) },
  returns: v.object({ provider, last4: v.string() }),
  handler: async (ctx, args) => {
    if (!providerAllowed(ctx.readerId, args.provider))
      throw new ConvexError("This provider is unavailable for this account.");
    await requireReaderLimit(ctx, ctx.readerId, "providerKeySave");
    const key = cleanProviderKey(args.apiKey);
    // Sealing first means a server without its encryption key never sends
    // the reader's key anywhere, and never stores it in plain text
    const sealed = await encryptProviderKey(key, ctx.readerId, args.provider);
    await validateProviderKey(args.provider, key);
    const last4 = key.slice(-4);
    await ctx.runMutation(internal.providerCredentials.store, {
      userId: ctx.readerId,
      provider: args.provider,
      ...sealed,
      last4,
    });
    return { provider: args.provider, last4 };
  },
});

export const store = internalMutation({
  args: {
    userId: v.string(),
    provider,
    ciphertext: v.string(),
    iv: v.string(),
    last4: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!providerAllowed(args.userId, args.provider))
      throw new ConvexError("This provider is unavailable for this account.");
    const now = Date.now();
    const existing = await ctx.db
      .query("providerCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", args.userId).eq("provider", args.provider),
      )
      .unique();
    const fields = {
      ciphertext: args.ciphertext,
      iv: args.iv,
      last4: args.last4,
      updatedAt: now,
      validatedAt: now,
      readingAllowedAt: now,
    };
    if (existing)
      await ctx.db.patch("providerCredentials", existing._id, fields);
    else
      await ctx.db.insert("providerCredentials", {
        userId: args.userId,
        provider: args.provider,
        createdAt: now,
        ...fields,
      });
    // Re-run marginalia and embeddings skipped while there was no usable key
    await startCatchUp(ctx, args.userId);
    // and the books whose indexing stopped for want of one, paced
    await resumeBooks(ctx, args.userId, { respectCap: true });
    return null;
  },
});

export const allowSaved = mutation({
  args: { provider, updatedAt: v.number(), allowProcessing: v.literal(true) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!providerAllowed(ctx.readerId, args.provider))
      throw new ConvexError("This provider is unavailable for this account.");
    const row = await ctx.db
      .query("providerCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", ctx.readerId).eq("provider", args.provider),
      )
      .unique();
    if (!row || row.updatedAt !== args.updatedAt)
      throw new ConvexError(
        "The key changed. Check the connection and try again.",
      );
    if (row.readingAllowedAt !== undefined) return null;
    await ctx.db.patch("providerCredentials", row._id, {
      readingAllowedAt: Date.now(),
    });
    await startCatchUp(ctx, ctx.readerId);
    await resumeBooks(ctx, ctx.readerId, { respectCap: true });
    return null;
  },
});

export const remove = mutation({
  args: { provider },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("providerCredentials")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", ctx.readerId).eq("provider", args.provider),
      )
      .unique();
    if (row) await ctx.db.delete("providerCredentials", row._id);
    return null;
  },
});

/**
 * Sealed keys and model choices for the provider router (lib/router.ts).
 * Internal only: the ciphertext leaves the database solely for actions that
 * decrypt it to call that provider.
 */
export const routing = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const plan = await readingPlan(ctx, args.userId);
    return {
      credentials: (await savedCredentials(ctx, args.userId)).map((row) => ({
        provider: row.provider,
        ciphertext: row.ciphertext,
        iv: row.iv,
      })),
      models: await savedModelChoices(ctx, args.userId),
      chatgptModels: plan?.models ?? null,
      chatgptPaused: plan?.paused ?? false,
    };
  },
});
