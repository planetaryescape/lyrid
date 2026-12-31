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

export interface Draft {
  text: string;
  key: string;
  sent: readonly string[];
}

export interface StoredNote {
  id: string;
  body: string;
}

export const newDraft = (): Draft => ({
  text: "",
  key: `lyrid:ext:${crypto.randomUUID()}`,
  sent: [],
});

export function changeFor({ text, sent }: Draft, stored: string) {
  if (stored === text) return "none";
  if (sent.includes(stored)) return "update";
  const onlyText = sent.length > 0 && sent.every((entry) => entry === text);
  return onlyText ? "none" : "separate";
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
  unsaved?: boolean;
}

function parseDraft(value: unknown): Draft | null {
  if (!value || typeof value !== "object") return null;
  const { text, key, sent } = value as Record<string, unknown>;
  return typeof text === "string" && text && typeof key === "string" && key
    ? {
        text,
        key,
        sent: Array.isArray(sent)
          ? sent.filter((entry) => typeof entry === "string")
          : [],
      }
    : null;
}

let lastChange: Promise<unknown> = Promise.resolve();

function inOrder<T>(change: () => Promise<T>): Promise<T> {
  const next = lastChange.then(change);
  lastChange = next.catch(() => {});
  return next;
}

async function storedDraft(key: string, storage: SessionStorageArea) {
  if (memoryFallback.has(key)) return parseDraft(memoryFallback.get(key));
  try {
    return parseDraft((await storage.get(key))[key]);
  } catch {
    return null;
  }
}

export const readDraft = (
  articleId: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<Draft | null> =>
  inOrder(() => storedDraft(draftKey(articleId, place), storage));

async function removeDraft(key: string, storage: SessionStorageArea) {
  memoryFallback.delete(key);
  try {
    await storage.remove(key);
  } catch {
    memoryFallback.delete(key);
  }
}

export const writeDraft = (
  articleId: string,
  place: string,
  draft: Draft,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> =>
  inOrder(async () => {
    const key = draftKey(articleId, place);
    if (!draft.text) return removeDraft(key, storage);
    try {
      await storage.set({ [key]: draft });
      if (storage !== memoryStorage) memoryFallback.delete(key);
    } catch {
      memoryFallback.set(key, draft);
    }
  });

export const clearDraft = (
  articleId: string,
  place: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> =>
  inOrder(() => removeDraft(draftKey(articleId, place), storage));

export const clearSavedDraft = (
  articleId: string,
  place: string,
  saved: { key: string; text?: string },
  storage: SessionStorageArea = defaultStorage(),
): Promise<void> =>
  inOrder(async () => {
    const key = draftKey(articleId, place);
    const stored = await storedDraft(key, storage);
    if (
      stored?.key === saved.key &&
      (saved.text === undefined || stored.text.trim() === saved.text.trim())
    )
      await removeDraft(key, storage);
  });

export async function readArticleConversation(
  articleId: string,
  storage: SessionStorageArea = defaultStorage(),
): Promise<StoredArticleConversation | null> {
  const key = articleAskKey(articleId);
  try {
    const raw = memoryFallback.get(key) ?? (await storage.get(key))[key];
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
      unsaved: candidate.unsaved === true,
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
    if (storage !== memoryStorage) memoryFallback.delete(key);
  } catch {
    if (!conversation) memoryFallback.delete(key);
    else memoryFallback.set(key, conversation);
  }
}
