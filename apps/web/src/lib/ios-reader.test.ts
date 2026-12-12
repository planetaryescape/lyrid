import { expect, it, vi } from "vitest";
import { readingClient } from "./ios-reader";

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
