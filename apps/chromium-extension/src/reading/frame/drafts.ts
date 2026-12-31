import type { Turn } from "@lyrid/capture/reading";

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
    for (const [k, v] of Object.entries(items)) {
      memoryFallback.set(k, v);
    }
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

export function articleAskKey(articleId: string): string {
  return `lyrid:article-ask:${articleId}`;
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
    return "";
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
      return;
    }
    await storage.set({ [key]: value });
  } catch {
    memoryFallback.set(key, value);
  }
}

export async function clearDraft(
  articleId: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> {
  const key = draftKey(articleId, place);
  try {
    await storage.remove(key);
  } catch {
    memoryFallback.delete(key);
  }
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
      return;
    }
    await storage.set({ [key]: conversation });
  } catch {
    if (!conversation) memoryFallback.delete(key);
    else memoryFallback.set(key, conversation);
  }
}
