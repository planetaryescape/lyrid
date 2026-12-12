import { expect, it, vi } from "vitest";
import { confirmedSignOut, readingClient } from "./ios-reader";

it("reads and writes only for the connected account", async () => {
  const client = {
    action: vi.fn(),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn().mockResolvedValue("note"),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "mutation", "userNotes:create", { contentPlain: "A note" }),
  ).resolves.toBe("note");
  await expect(
    send("other", "mutation", "userNotes:create", {}),
  ).rejects.toThrow("Account changed");
  await expect(
    send("me", "mutation", "readerBootstrap:get", {}),
  ).rejects.toThrow();
  expect(client.mutation).toHaveBeenCalledTimes(1);
});

it("drops a queued write when the reader signs out", async () => {
  let active = true;
  const client = {
    action: vi.fn(),
    query: vi.fn().mockImplementation(async () => {
      active = false;
      return "me";
    }),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => active);
  await expect(send("me", "mutation", "impressions:save", {})).rejects.toThrow(
    "Account changed",
  );
  expect(client.mutation).not.toHaveBeenCalled();
});

it("saves a link through the account action and rejects other actions", async () => {
  const client = {
    action: vi.fn().mockResolvedValue({ articleId: "tea" }),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "action", "actions/addArticleByUrl:add", {
      url: "https://example.org/tea",
    }),
  ).resolves.toEqual({ articleId: "tea" });
  await expect(send("me", "action", "articles:restore", {})).rejects.toThrow();
  expect(client.action).toHaveBeenCalledTimes(1);
});

it("keeps downloads visible while offline or refreshing the account", () => {
  expect(confirmedSignOut(true, false, null)).toBe(false);
  expect(confirmedSignOut(false, true, null)).toBe(false);
  expect(confirmedSignOut(false, false, { status: 503 })).toBe(false);
  expect(confirmedSignOut(false, false, { status: 401 })).toBe(true);
  expect(confirmedSignOut(false, false, null)).toBe(true);
});

it("drops a timed out request that was still checking the account", async () => {
  const controller = new AbortController();
  const client = {
    action: vi.fn(),
    query: vi.fn().mockImplementation(async () => {
      controller.abort();
      return "me";
    }),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  await expect(
    send("me", "mutation", "savedArticles:save", {}, controller.signal),
  ).rejects.toThrow();
  expect(client.mutation).not.toHaveBeenCalled();
});

it("preserves binary speech clips across the WebKit JSON boundary", async () => {
  const bytes = Uint8Array.from({ length: 20001 }, (_, i) => i % 256);
  const client = {
    action: vi.fn().mockResolvedValue(bytes.buffer),
    query: vi.fn().mockResolvedValue("me"),
    mutation: vi.fn(),
  };
  const send = readingClient(client, () => true);
  expect(await send("me", "action", "speech:clip", {})).toBe(
    Buffer.from(bytes).toString("base64"),
  );
  await expect(send("me", "query", "speech:clip", {})).rejects.toThrow();
  await expect(send("me", "query", "bible:preferences", {})).resolves.toBe(
    "me",
  );
});
