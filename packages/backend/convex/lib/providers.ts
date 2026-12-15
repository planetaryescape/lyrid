// The AI providers a reader can connect, and the small curated set of models
// each one offers. Model IDs are namespaced ("provider:model") so the router
// knows which API to call; `model` is the provider's own ID.

import { DEFAULT_USER_ID } from "./constants";

/** Providers a reader connects with an API key. */
export const PROVIDERS = ["openrouter", "openai", "anthropic"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * Every provider a model can come from. "chatgpt" is a reader's ChatGPT plan,
 * connected with Sign in with ChatGPT; it exists only for readers the server
 * offers it to (see chatgptSignIn) and its models come from their account.
 */
export type ModelProvider = Provider | "chatgpt";

export const PROVIDER_NAMES: Record<ModelProvider, string> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT",
};

const HOST_ID =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function chatgptHostId(): string | null {
  const id = process.env.CHATGPT_HOST_ID?.trim() ?? "";
  return HOST_ID.test(id) ? id : null;
}

export function chatgptSignIn(userId: string): "browser" | "app" | null {
  if (process.env.CHATGPT_PLAN_ENABLED?.trim() !== "true") return null;
  const origin = process.env.CONVEX_CLOUD_URL;
  if (
    !origin ||
    !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/.test(origin)
  )
    return null;
  if (!process.env.CHATGPT_CLIENT_ID?.trim())
    return userId === DEFAULT_USER_ID && chatgptHostId() ? "app" : null;
  const redirect = process.env.CHATGPT_REDIRECT_URI?.trim();
  if (!redirect) return null;
  try {
    return new URL(redirect).protocol === "https:" ? "browser" : null;
  } catch {
    return null;
  }
}

export const CHATGPT_MODEL_PREFIX = "chatgpt:";

export function chatgptModel(slug: string, name: string): CatalogModel {
  return {
    id: `${CHATGPT_MODEL_PREFIX}${slug}`,
    provider: "chatgpt",
    model: slug,
    name,
  };
}

export function planTwin(
  model: CatalogModel,
  chatgpt: readonly CatalogModel[],
): CatalogModel | null {
  const slug =
    model.provider === "openai"
      ? model.model
      : model.provider === "openrouter" && model.model.startsWith("openai/")
        ? model.model.slice("openai/".length)
        : null;
  return chatgpt.find((plan) => plan.model === slug) ?? null;
}

export const MAX_CHAIN_TARGETS = 4;

/** Providers that can make 1536-dimension `text-embedding-3-small` vectors, preferred first. */
export const EMBEDDING_PROVIDERS = ["openai", "openrouter"] as const;
export type EmbeddingProvider = (typeof EMBEDDING_PROVIDERS)[number];

export const MODEL_ROLES = ["annotations", "quick", "deep"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export interface CatalogModel {
  id: string;
  provider: ModelProvider;
  model: string;
  name: string;
}

function entry(provider: Provider, model: string, name: string): CatalogModel {
  return { id: `${provider}:${model}`, provider, model, name };
}

const GEMINI_NEON = entry(
  "openrouter",
  "google/gemini-4-neon",
  "Gemini 4 Neon",
);
const CLAUDE_OPUS = entry(
  "openrouter",
  "anthropic/claude-opus-5.5",
  "Claude Opus 5.5",
);
const GPT_ASTRA = entry("openrouter", "openai/gpt-6.3-astra", "GPT-6.3 Astra");

// Keep this short and current. Correct a provider's model ID here only.
export const MODEL_CATALOG: readonly CatalogModel[] = [
  entry("openrouter", "anthropic/claude-haiku-5.5", "Claude Haiku 5.5"),
  entry("openrouter", "deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash"),
  entry("openrouter", "openai/gpt-6-luna", "GPT-6 Luna"),
  // Stronger and slower, for readers who want depth over speed
  entry("openrouter", "anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5"),
  // OpenRouter has no GPT-6 Terra yet; this alias always runs the newest
  // Terra (GPT-5.6 Terra on 2026-10-16) and moves up when 6 Terra lands
  entry("openrouter", "~openai/gpt-terra-latest", "GPT Terra (latest)"),
  GEMINI_NEON,
  CLAUDE_OPUS,
  GPT_ASTRA,
  entry("openai", "gpt-6-luna", "GPT-6 Luna"),
  entry("openai", "gpt-6.1-sol", "GPT-6.1 Sol"),
  entry("openai", "gpt-6.3-astra", "GPT-6.3 Astra"),
  entry("anthropic", "claude-haiku-5-5", "Claude Haiku 5.5"),
  entry("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
  entry("anthropic", "claude-opus-5-5", "Claude Opus 5.5"),
];

export const READING_PANEL = {
  id: "panel:neon-opus-astra",
  name: "Gemini 4 Neon, Opus 5.5 and GPT-6.3 Astra together",
  provider: "openrouter" as const,
  readers: [GEMINI_NEON, CLAUDE_OPUS, GPT_ASTRA],
  editors: [GEMINI_NEON, CLAUDE_OPUS],
};

export function panelChosen(
  chosen: string | undefined,
  providers: readonly ModelProvider[],
): boolean {
  return (
    chosen === READING_PANEL.id && providers.includes(READING_PANEL.provider)
  );
}

export const COUNCIL_RANK = 4;

const MODEL_RANKS: Record<string, number> = {
  "gemini-4-neon": 3,
  "claude-opus-5-5": 3,
  "gpt-6-3-astra": 3,
  "claude-sonnet-5-5": 2,
  "gpt-terra-latest": 2,
  "gpt-6-1-sol": 2,
};

export function modelRank(id: string): number {
  const model = id.slice(id.indexOf(":") + 1);
  const bare = model.slice(model.lastIndexOf("/") + 1).replaceAll(".", "-");
  return MODEL_RANKS[bare] ?? 1;
}

const PLAN_ORDER = [
  "chatgpt:gpt-6.3-astra",
  "chatgpt:gpt-6.2-astra",
  "chatgpt:gpt-6.2-sol",
  "chatgpt:gpt-6.1-sol",
  "chatgpt:gpt-6-luna",
];

function readingPlan(available: CatalogModel[]) {
  const priority = (model: CatalogModel) => {
    const index = PLAN_ORDER.indexOf(model.id);
    return index < 0 ? PLAN_ORDER.length : index;
  };
  return available
    .filter((model) => model.provider === "chatgpt")
    .sort((a, b) => priority(a) - priority(b));
}

const ROLE_DEFAULTS: Record<ModelRole, string[]> = {
  annotations: [
    "openrouter:anthropic/claude-haiku-5.5",
    "anthropic:claude-haiku-5-5",
    "openai:gpt-6-luna",
    "chatgpt:gpt-6-luna",
  ],
  quick: [
    "openrouter:deepseek/deepseek-v4.1-flash",
    "openai:gpt-6-luna",
    "anthropic:claude-haiku-5-5",
    "chatgpt:gpt-6-luna",
  ],
  deep: [
    "openrouter:openai/gpt-6-luna",
    "openai:gpt-6.1-sol",
    "anthropic:claude-sonnet-5-5",
    "chatgpt:gpt-6.1-sol",
  ],
};

/** Tried when the chosen model fails (rate limit, outage), first available wins. */
const FALLBACKS = [
  "openrouter:anthropic/claude-haiku-5.5",
  "openrouter:openai/gpt-6-luna",
  "openai:gpt-6-luna",
  "anthropic:claude-haiku-5-5",
  "openai:gpt-6.1-sol",
  "anthropic:claude-sonnet-5-5",
];

export const NO_PROVIDER_MESSAGE =
  "For online answers, check your connections in Your account.";
export const NO_EMBEDDINGS_MESSAGE =
  "Search needs an OpenAI or OpenRouter key. Add one in Your account.";

export function isProvider(value: string): value is Provider {
  return (PROVIDERS as readonly string[]).includes(value);
}

const REPLACED_MODELS: Record<string, string> = {
  "openrouter:google/gemini-3.8-flash": "openrouter:anthropic/claude-haiku-5.5",
};

/** Settings saved before keys were per reader hold bare OpenRouter IDs. */
export function normalizeModelId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const full = id.includes(":") ? id : `openrouter:${id}`;
  return REPLACED_MODELS[full] ?? full;
}

/**
 * The models the reader's providers reach. `chatgpt` holds the models their
 * ChatGPT plan lists, used only while "chatgpt" is among their providers.
 */
export function availableModels(
  providers: readonly ModelProvider[],
  chatgpt: readonly CatalogModel[] = [],
): CatalogModel[] {
  return [
    ...MODEL_CATALOG.filter((model) => providers.includes(model.provider)),
    ...(providers.includes("chatgpt") ? chatgpt : []),
  ];
}

/** The reader's chosen model if their keys still reach it, else a default they can use. */
export function selectModel(
  chosen: string | undefined,
  role: ModelRole,
  providers: readonly ModelProvider[],
  chatgpt: readonly CatalogModel[] = [],
  mode: "reading" | "capped" = "reading",
): CatalogModel | null {
  if (mode === "capped" && chosen?.startsWith(CHATGPT_MODEL_PREFIX))
    return null;
  if (role === "annotations" && panelChosen(chosen, providers))
    return GEMINI_NEON;
  const available = availableModels(
    providers,
    mode === "reading" ? chatgpt : [],
  );
  const byId = (id: string | undefined) =>
    available.find((model) => model.id === id);
  return (
    byId(normalizeModelId(chosen)) ??
    (mode === "reading" ? readingPlan(available)[0] : undefined) ??
    ROLE_DEFAULTS[role].map(byId).find(Boolean) ??
    available[0] ??
    null
  );
}

/** The chosen model followed by a different one of the reader's own models. */
export function modelChain(
  chosen: string | undefined,
  role: ModelRole,
  providers: readonly ModelProvider[],
  chatgpt: readonly CatalogModel[] = [],
  mode: "reading" | "capped" = "reading",
): CatalogModel[] {
  const primary = selectModel(chosen, role, providers, chatgpt, mode);
  if (!primary) return [];
  const available = availableModels(
    providers,
    mode === "reading" ? chatgpt : [],
  );
  const planFirst = mode === "reading" && primary.provider === "chatgpt";
  const fallback = [
    ...(mode === "reading" ? readingPlan(available) : []),
    ...(planFirst
      ? [
          available.find((model) => model.id === "openai:gpt-6.1-sol"),
          available.find((model) => model.id === "anthropic:claude-sonnet-5-5"),
          available.find(
            (model) => model.id === "openrouter:anthropic/claude-sonnet-5.5",
          ),
        ]
      : []),
    ...FALLBACKS.map((id) => available.find((model) => model.id === id)),
    ...available,
  ].find((model) => model && model.id !== primary.id);
  return fallback ? [primary, fallback] : [primary];
}

export function embeddingProvider(
  providers: readonly ModelProvider[],
): EmbeddingProvider | null {
  return EMBEDDING_PROVIDERS.find((p) => providers.includes(p)) ?? null;
}

/**
 * A loggable provider failure. Auth errors can quote part of the key that was
 * sent, so their bodies are dropped.
 */
export function providerFailure(status: number, body: string): Error {
  if (status === 401 || status === 403)
    return new Error(`Provider refused the key (${status})`);
  return new Error(`Provider returned ${status}: ${body.slice(0, 500)}`);
}

/**
 * Whether a call failed because the provider refused the reader's key (401 or
 * 403): from an embeddings request, a model call, or the model fallback's own
 * "didn't accept your saved key" error. Such a failure is the key's, not the
 * work's, so it pauses indexing instead of spending a try.
 */
export function isAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { statusCode?: unknown }).statusCode;
  if (status === 401 || status === 403) return true;
  const data = (error as { data?: unknown }).data;
  const message =
    typeof data === "string" ? data : (error as { message?: unknown }).message;
  return (
    typeof message === "string" &&
    /refused the key|didn't accept your saved key/.test(message)
  );
}
