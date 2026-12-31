import { describe, expect, test } from "bun:test";
import {
  clearDraft,
  readArticleConversation,
  readDraft,
  type SessionStorageArea,
  writeArticleConversation,
  writeDraft,
} from "./drafts";

function fakeSessionStorage(): SessionStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(key) {
      return store.has(key) ? { [key]: store.get(key) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(key) {
      store.delete(key);
    },
  };
}

describe("reading frame draft survival", () => {
  test("preserves unsent drafts and article conversations across frame close and reopen", async () => {
    const storage = fakeSessionStorage();
    await writeDraft("art_1", "note:edit:n_1", "Still drafting this thought", storage);
    await writeDraft("art_1", "margin-reply:m_2", "Check the later citation", storage);
    await writeDraft("art_2", "note:edit:n_1", "Other article text", storage);

    expect(await readDraft("art_1", "note:edit:n_1", storage)).toBe(
      "Still drafting this thought",
    );
    expect(await readDraft("art_1", "margin-reply:m_2", storage)).toBe(
      "Check the later citation",
    );
    expect(await readDraft("art_2", "note:edit:n_1", storage)).toBe(
      "Other article text",
    );

    await clearDraft("art_1", "note:edit:n_1", storage);
    expect(await readDraft("art_1", "note:edit:n_1", storage)).toBe("");

    await writeArticleConversation(
      "art_1",
      {
        answerId: "ans_1",
        keptId: null,
        turns: [
          { role: "user", content: "What is the strongest assumption?" },
          { role: "assistant", content: "That teams stay small ¶4." },
        ],
      },
      storage,
    );
    const restored = await readArticleConversation("art_1", storage);
    expect(restored?.turns.length).toBe(2);
    expect(restored?.turns[1]?.content).toBe("That teams stay small ¶4.");
  });
});
