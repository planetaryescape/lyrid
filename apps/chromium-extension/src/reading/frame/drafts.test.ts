import { describe, expect, test } from "bun:test";
import {
  clearSavedDraft,
  passageDraftPlace,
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
  test("preserves unsent drafts with their save key, and article conversations, across reopen", async () => {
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

    const draft = { text: "Unsent passage note", key: "key_1", sent: true };
    await writeDraft("art_1", placeA, draft, storage);
    expect(await readDraft("art_1", placeSame, storage)).toEqual(draft);

    const older = { ...draft, text: "Unsent" };
    await clearSavedDraft("art_1", placeA, older, storage);
    expect(await readDraft("art_1", placeSame, storage)).toEqual(draft);
    await clearSavedDraft("art_1", placeA, draft, storage);
    expect(await readDraft("art_1", placeSame, storage)).toBeNull();

    await writeArticleConversation(
      "art_1",
      {
        answerId: "ans_1",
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
