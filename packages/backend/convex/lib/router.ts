// Resolves which provider, model and key serve a library's AI request. Keys
// come only from that library's own saved credentials (plus the owner's
// transition key); a request never falls back to another reader's key. A
// ChatGPT plan, when the server offers it, is the reader's own connection too.

import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import {
  ChatGPTRequestError,
  isTerminalChatGPTError,
} from "./chatgptResponses";
import { chatgptAccessToken, type PlanConnection } from "./chatgptTokens";
import { type EmbeddingTarget, embedTexts } from "./embeddings";
import { decryptProviderKey } from "./providerKeys";
import {
  type CatalogModel,
  embeddingProvider,
  type ModelProvider,
  type ModelRole,
  modelChain,
  panelChosen,
  planTwin,
  READING_PANEL,
} from "./providers";
import type { TargetCredential } from "./providerTarget";

/** For a ChatGPT model, `apiKey` is the reader's fresh plan access token. */
export type ProviderTarget = CatalogModel &
  TargetCredential & { yields?: true };

export interface ReaderAI {
  providers: ModelProvider[];
  chatgptPaused: boolean;
  /** The models to try in order for a role; empty when the reader has no key. */
  chain(role: ModelRole, options?: { plan?: boolean }): ProviderTarget[];
  panel(): { readers: ProviderTarget[][]; editors: ProviderTarget[] } | null;
  /** Where to embed text, or null without an OpenAI or OpenRouter key. */
  embedder(): EmbeddingTarget | null;
  /** Records what a failed ChatGPT request says about the reader's connection. */
  noteFailure(error: unknown): Promise<void>;
}

type Runner = Pick<ActionCtx, "runQuery" | "runMutation">;

export async function loadReaderAI(
  ctx: Runner,
  userId: string,
  {
    text = true,
    signal,
  }: {
    text?: boolean;
    roles?: ModelRole[];
    signal?: AbortSignal;
  } = {},
): Promise<ReaderAI> {
  signal?.throwIfAborted();
  const routing = await ctx.runQuery(internal.providerCredentials.routing, {
    userId,
  });
  const keys = new Map<ModelProvider, string>();
  for (const row of routing.credentials) {
    try {
      keys.set(row.provider, await decryptProviderKey({ ...row, userId }));
    } catch {
      // A row that won't open (moved, tampered, or a rotated server key) is unusable
      console.error(`Couldn't open a saved ${row.provider} key`);
    }
  }

  // Embedding-only callers don't need the plan, so they never refresh its token
  const chatgptModels = routing.chatgptModels ?? [];
  const availableProviders: ModelProvider[] = [
    ...keys.keys(),
    ...(routing.chatgptModels ? ["chatgpt" as const] : []),
  ];
  // Deliberately not tied to caller cancellation: rotating refresh tokens must
  // finish publishing under their lease even when the caller presses Stop.
  let planToken: Promise<string> | undefined;
  let planConnection: PlanConnection | undefined;
  let planFailure: ChatGPTRequestError | undefined;
  const resolvePlan = () => {
    if (routing.chatgptPaused)
      throw new ChatGPTRequestError(
        429,
        "subscription_sharing_usage_limit_exceeded",
      );
    planToken ??= chatgptAccessToken(ctx, userId)
      .catch((error) => {
        if (error instanceof ConvexError)
          throw new ChatGPTRequestError(401, "invalid_client");
        throw error;
      })
      .then((access) => {
        if (!access) throw new ChatGPTRequestError(401, "invalid_user");
        planConnection = access.connection;
        return access.token;
      });
    return planToken;
  };
  const resolvePlanFirst = async () => {
    if (planFailure) throw planFailure;
    return resolvePlan();
  };
  const providers = text ? availableProviders : [...keys.keys()];
  signal?.throwIfAborted();
  const target = (model: CatalogModel): ProviderTarget =>
    model.provider === "chatgpt"
      ? { ...model, apiKey: "", resolveApiKey: resolvePlan }
      : { ...model, apiKey: keys.get(model.provider) ?? "" };
  const planFirst = (models: CatalogModel[]): ProviderTarget[] => {
    const seen = new Set<string>();
    return models.flatMap((model) => {
      if (seen.has(model.id)) return [];
      seen.add(model.id);
      const twin = providers.includes("chatgpt")
        ? planTwin(model, chatgptModels)
        : null;
      if (!twin || seen.has(twin.id)) return [target(model)];
      seen.add(twin.id);
      return [
        {
          ...target(twin),
          resolveApiKey: resolvePlanFirst,
          yields: true as const,
        },
        target(model),
      ];
    });
  };

  return {
    providers,
    chatgptPaused: routing.chatgptPaused ?? false,
    chain: (role, { plan = true } = {}) => {
      const models = modelChain(
        routing.models[role],
        role,
        providers,
        chatgptModels,
        plan ? "reading" : "capped",
      );
      return plan ? planFirst(models) : models.map(target);
    },
    panel: () => {
      if (!panelChosen(routing.models.annotations, providers)) return null;
      if (!keys.has(READING_PANEL.provider)) return null;
      return {
        readers: READING_PANEL.readers.map((model) => planFirst([model])),
        editors: READING_PANEL.editors.map(target),
      };
    },
    embedder: () => {
      const provider = embeddingProvider(providers);
      const apiKey = provider && keys.get(provider);
      if (!provider || !apiKey) return null;
      const target: EmbeddingTarget = { provider, apiKey };
      if (signal) target.signal = signal;
      return target;
    },
    noteFailure: async (error) => {
      if (!isTerminalChatGPTError(error) || error === planFailure) return;
      planFailure = error;
      if (!planConnection) return;
      const used = { userId, connection: planConnection };
      if (error.kind === "reconnect")
        await ctx.runMutation(internal.chatgpt.markReconnect, used);
      else if (error.kind === "not_eligible")
        await ctx.runMutation(internal.chatgpt.markPlanUnavailable, used);
      else if (error.kind === "usage_limit")
        await ctx.runMutation(internal.chatgpt.pausePlan, used);
    },
  };
}

/**
 * Embeds with the library's own key. Returns null, without calling anyone,
 * when the library has no embedding-capable key, so the write can go ahead
 * unembedded and be backfilled later.
 */
export async function embedForLibrary(
  ctx: Runner,
  userId: string,
  texts: string[],
): Promise<number[][] | null> {
  const target = (await loadReaderAI(ctx, userId, { text: false })).embedder();
  if (!target) return null;
  return embedTexts(target, texts);
}
