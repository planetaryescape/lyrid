import { describe, expect, test } from "bun:test";
import {
  clearDraft,
  passageDraftPlace,
  readArticleConversation,
  readDraft,
  readOrCreateClientKey,
  resetClientKey,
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
  test("preserves unsent drafts, passage keys, retry client keys, and article conversations across reopen", async () => {
    const storage = fakeSessionStorage();
    const placeA = passageDraftPlace({
      text: "quiet margin",
      prefix: "in the ",
    });
    const placeSame = passageDraftPlace({
      text: "quiet margin",
      prefix: "in the ",
    });
    const placeOther = passageDraftPlace({
      text: "quiet margin",
      prefix: "at the ",
    });
    expect(placeA).toBe(placeSame);
    expect(placeA).not.toBe(placeOther);

    await writeDraft("art_1", placeA, "Unsent passage note", storage);
    expect(await readDraft("art_1", placeSame, storage)).toBe(
      "Unsent passage note",
    );

    const k1 = await readOrCreateClientKey(
      "art_1",
      "margin-reply:m_2",
      storage,
    );
    const kRetry = await readOrCreateClientKey(
      "art_1",
      "margin-reply:m_2",
      storage,
    );
    expect(kRetry).toBe(k1);
    const kNext = await resetClientKey("art_1", "margin-reply:m_2", storage);
    expect(kNext).not.toBe(k1);

    await clearDraft("art_1", placeA, storage);
    expect(await readDraft("art_1", placeSame, storage)).toBe("");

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
