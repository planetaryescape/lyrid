import { expect, test } from "bun:test";
import { type Draft, readDraft, writeDraft } from "./drafts";
import { saverFor } from "./use-autosave";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("the last words win when saves are slow, lost or outlive their editor", async () => {
  const server = new Map<string, string>();
  const calls: string[] = [];
  let answer: (() => void) | undefined;
  let lose = false;
  const send = async (call: string, id: string, text: string) => {
    calls.push(call);
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.set(id, text);
    if (lose) throw new Error("The reply was lost.");
    return { id, body: text };
  };
  const editor = () => ({
    current: {
      create: ({ text }: Draft) => send(`create ${text}`, "n1", text),
      update: async (id: string, text: string) => {
        await send(`update ${text}`, id, text);
      },
    },
  });
  const reply = async () => {
    answer?.();
    await settle();
  };
  const passage = () => saverFor("a1", "note:new:line", null, "");

  const first = passage();
  const close = first.attach(editor());
  first.change("One");
  first.flush();
  first.change("One two");
  close();
  expect(await readDraft("a1", "note:new:line")).toMatchObject({
    text: "One two",
    sent: ["One"],
  });

  const reopened = passage();
  const closeAgain = reopened.attach(editor());
  expect(reopened.read().value).toBe("One two");
  reopened.change("One two three");
  reopened.flush();
  await reply();
  await reply();
  expect(calls).toEqual(["create One", "update One two three"]);
  expect(server.get("n1")).toBe("One two three");
  expect(reopened.read()).toMatchObject({ state: "saved", dirty: false });
  expect(passage()).not.toBe(reopened);

  lose = true;
  reopened.change("Changed");
  reopened.flush();
  reopened.change("One two three");
  reopened.flush();
  await reply();
  lose = false;
  await reply();
  expect(server.get("n1")).toBe("One two three");
  expect(reopened.read().state).toBe("saved");

  lose = true;
  reopened.change("Kept after a failure");
  closeAgain();
  await reply();
  const later = saverFor("a1", "note:edit:n1", "n1", "One two three");
  expect(later.read()).toMatchObject({
    value: "Kept after a failure",
    state: "error",
  });
});

test("words typed during a retry never replace a note that was edited elsewhere", async () => {
  const place = "note:new:line";
  await writeDraft("a2", place, { text: "Old", key: "k", sent: ["Old"] });
  const notes = new Map([["n2", "Edited in Lyrid"]]);
  const update = async (id: string, text: string) => void notes.set(id, text);
  const saver = saverFor("a2", place, null, "");
  await settle();
  saver.attach({
    current: {
      update,
      create: async ({ key, text }: Draft) => {
        await settle();
        const id = key === "k" ? "n2" : "n3";
        if (id === "n3") notes.set(id, text);
        return { id, body: notes.get(id) ?? "" };
      },
    },
  });
  saver.change("Old");
  saver.flush();
  saver.change("Old and more");
  saver.flush();
  for (let i = 0; i < 6; i++) await settle();
  expect([...notes]).toEqual([
    ["n2", "Edited in Lyrid"],
    ["n3", "Old and more"],
  ]);
});
