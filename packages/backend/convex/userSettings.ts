import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  query,
} from "./functions";
import {
  availableModels,
  MODEL_ROLES,
  type ModelRole,
  normalizeModelId,
  panelChosen,
  READING_PANEL,
  selectModel,
} from "./lib/providers";
import {
  readerProviders,
  savedModelChoices,
  settingsField,
  settingsRow,
} from "./lib/readerAI";
import { readerVoices } from "./lib/speechVoices";

const role = v.union(
  v.literal("annotations"),
  v.literal("quick"),
  v.literal("deep"),
);

/**
 * The reader's model per role, from the models their own keys reach. A choice
 * whose key was removed falls back to a default; null means no key at all.
 */
export const getModels = query({
  args: {},
  returns: v.object({
    overrides: v.object({
      annotations: v.optional(v.string()),
      quick: v.optional(v.string()),
      deep: v.optional(v.string()),
    }),
    selected: v.object({
      annotations: v.union(v.string(), v.null()),
      quick: v.union(v.string(), v.null()),
      deep: v.union(v.string(), v.null()),
    }),
    available: v.array(
      v.object({ id: v.string(), name: v.string(), provider: v.string() }),
    ),
    panels: v.array(
      v.object({ id: v.string(), name: v.string(), provider: v.string() }),
    ),
  }),
  handler: async (ctx) => {
    const { providers, chatgptModels } = await readerProviders(
      ctx,
      ctx.readerId,
    );
    const chosen = await savedModelChoices(ctx, ctx.readerId);
    const selected = Object.fromEntries(
      MODEL_ROLES.map((r) => [
        r,
        selectModel(chosen[r], r, providers, chatgptModels)?.id ?? null,
      ]),
    ) as Record<ModelRole, string | null>;
    if (panelChosen(chosen.annotations, providers))
      selected.annotations = READING_PANEL.id;
    return {
      selected,
      overrides: {
        annotations: normalizeModelId(chosen.annotations),
        quick: normalizeModelId(chosen.quick),
        deep: normalizeModelId(chosen.deep),
      },
      available: availableModels(providers, chatgptModels).map(
        ({ id, name, provider }) => ({
          id,
          name,
          provider,
        }),
      ),
      panels: providers.includes(READING_PANEL.provider)
        ? [
            {
              id: READING_PANEL.id,
              name: READING_PANEL.name,
              provider: READING_PANEL.provider,
            },
          ]
        : [],
    };
  },
});

async function storeModel(
  ctx: MutationCtx,
  userId: string,
  choice: { role: ModelRole; model: string | null },
) {
  const { providers, chatgptModels } = await readerProviders(ctx, userId);
  if (
    choice.model !== null &&
    !(choice.role === "annotations" && panelChosen(choice.model, providers)) &&
    !availableModels(providers, chatgptModels).some(
      (m) => m.id === choice.model,
    )
  )
    throw new ConvexError(
      "That model isn't available with your saved keys. Add its provider in Your account.",
    );
  const row = await settingsRow(ctx, userId);
  const patch = {
    [settingsField(choice.role)]: choice.model ?? undefined,
    updatedAt: Date.now(),
  };
  if (row) await ctx.db.patch("userSettings", row._id, patch);
  else if (choice.model !== null)
    await ctx.db.insert("userSettings", { userId, ...patch });
}

export const setModel = mutation({
  args: { role, model: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await storeModel(ctx, ctx.readerId, args);
    return null;
  },
});

export const assignModel = internalMutation({
  args: { userId: v.string(), role, model: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, ...choice }) => {
    await storeModel(ctx, userId, choice);
    return null;
  },
});

/** The voice Listen reads in, and the voices the reader can choose from. */
export const getSpeechVoice = query({
  args: {},
  returns: v.object({
    selected: v.string(),
    voices: v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        character: v.string(),
        provider: v.string(),
        available: v.boolean(),
        centsPerHour: v.union(v.number(), v.null()),
      }),
    ),
  }),
  handler: async (ctx) => {
    const row = await settingsRow(ctx, ctx.readerId);
    return readerVoices(ctx, ctx.readerId, row?.speechVoice);
  },
});

export const setSpeechVoice = mutation({
  args: { voice: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { voices } = await readerVoices(ctx, ctx.readerId);
    if (!voices.some((item) => item.id === args.voice && item.available))
      throw new ConvexError("That voice isn't available.");
    const row = await settingsRow(ctx, ctx.readerId);
    const patch = { speechVoice: args.voice, updatedAt: Date.now() };
    if (row) await ctx.db.patch("userSettings", row._id, patch);
    else
      await ctx.db.insert("userSettings", { userId: ctx.readerId, ...patch });
    return null;
  },
});
