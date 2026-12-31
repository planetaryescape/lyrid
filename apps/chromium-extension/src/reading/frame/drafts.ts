import type { PassageInput, Turn } from "@lyrid/capture/reading";

export interface SessionStorageArea {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string): Promise<void>;
}

const memoryFallback = new Map<string, unknown>();

const memoryStorage: SessionStorageArea = {
  async get(key) {
    return memoryFallback.has(key) ? { [key]: memoryFallback.get(key) } : {};
  },
  async set(items) {
    for (const [k, v] of Object.entries(items)) memoryFallback.set(k, v);
  },
  async remove(key) {
    memoryFallback.delete(key);
  },
};

function defaultStorage(): SessionStorageArea {
  const area = (
    globalThis as {
      chrome?: { storage?: { session?: SessionStorageArea } };
    }
  ).chrome?.storage?.session;
  return area ?? memoryStorage;
}

export function draftKey(articleId: string, place: string): string {
  return `lyrid:draft:${articleId}:${place}`;
}

export function clientKeyStorageKey(owner: string, place: string): string {
  return `lyrid:client-key:${owner}:${place}`;
}

export function clientKeyOwner(session: {
  articleId: string;
  tabId?: number;
}): string {
  return `${session.tabId ?? "page"}:${session.articleId}`;
}

export function articleAskKey(articleId: string): string {
  return `lyrid:article-ask:${articleId}`;
}

export function passageDraftPlace(passage: PassageInput): string {
  const raw = `${passage.prefix ?? ""}\u0000${passage.text}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `note:new:${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

export interface StoredArticleConversation {
  answerId: string;
  turns: Turn[];
  keptId: string | null;
}

export async function readDraft(
  articleId: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<string> {
  const key = draftKey(articleId, place);
  try {
    const result = await storage.get(key);
    const value = result[key];
    return typeof value === "string" ? value : "";
  } catch {
    const fallback = memoryFallback.get(key);
    return typeof fallback === "string" ? fallback : "";
  }
}

export async function writeDraft(
  articleId: string,
  place: string,
  value: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> {
  const key = draftKey(articleId, place);
  try {
    if (!value) {
      await storage.remove(key);
      memoryFallback.delete(key);
      return;
    }
    await storage.set({ [key]: value });
  } catch {
    if (!value) memoryFallback.delete(key);
    else memoryFallback.set(key, value);
  }
}

export async function clearDraft(
  articleId: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> {
  const key = draftKey(articleId, place);
  memoryFallback.delete(key);
  try {
    await storage.remove(key);
  } catch {
    memoryFallback.delete(key);
  }
}

export async function readOrCreateClientKey(
  owner: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<string> {
  const key = clientKeyStorageKey(owner, place);
  try {
    const result = await storage.get(key);
    const existing = result[key];
    if (typeof existing === "string" && existing.length > 0) return existing;
    const fresh = `lyrid:ext:${crypto.randomUUID()}`;
    await storage.set({ [key]: fresh });
    return fresh;
  } catch {
    const existing = memoryFallback.get(key);
    if (typeof existing === "string" && existing.length > 0) return existing;
    const fresh = `lyrid:ext:${crypto.randomUUID()}`;
    memoryFallback.set(key, fresh);
    return fresh;
  }
}

export async function resetClientKey(
  owner: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<string> {
  const key = clientKeyStorageKey(owner, place);
  const fresh = `lyrid:ext:${crypto.randomUUID()}`;
  memoryFallback.set(key, fresh);
  try {
    await storage.set({ [key]: fresh });
  } catch {
    memoryFallback.set(key, fresh);
  }
  return fresh;
}

export async function readArticleConversation(
  articleId: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<StoredArticleConversation | null> {
  const key = articleAskKey(articleId);
  try {
    const result = await storage.get(key);
    const raw = result[key];
    if (!raw || typeof raw !== "object") return null;
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate.answerId !== "string" ||
      !Array.isArray(candidate.turns)
    ) {
      return null;
    }
    const turns: Turn[] = [];
    for (const entry of candidate.turns) {
      if (
        entry &&
        typeof entry === "object" &&
        ((entry as Record<string, unknown>).role === "user" ||
          (entry as Record<string, unknown>).role === "assistant") &&
        typeof (entry as Record<string, unknown>).content === "string"
      ) {
        turns.push({
          role: (entry as { role: "user" | "assistant" }).role,
          content: (entry as { content: string }).content,
        });
      }
    }
    return {
      answerId: candidate.answerId,
      turns,
      keptId: typeof candidate.keptId === "string" ? candidate.keptId : null,
    };
  } catch {
    return null;
  }
}

export async function writeArticleConversation(
  articleId: string,
  conversation: StoredArticleConversation | null,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> {
  const key = articleAskKey(articleId);
  try {
    if (!conversation || conversation.turns.length === 0) {
      await storage.remove(key);
      memoryFallback.delete(key);
      return;
    }
    await storage.set({ [key]: conversation });
  } catch {
    if (!conversation) memoryFallback.delete(key);
    else memoryFallback.set(key, conversation);
  }
}
