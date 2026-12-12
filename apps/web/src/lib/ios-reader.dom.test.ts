// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { readingClient } from "./ios-reader";

it("only prepares page credit for matching leaf paragraphs", async () => {
  const client = {
    action: vi.fn(),
    query: vi
      .fn()
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce({
        article: {
          contentHtml:
            "<blockquote><p>Tea &amp; coffee</p></blockquote><p>Water</p>",
        },
      })
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce({
        article: { contentHtml: "<p>New version</p>" },
      }),
    mutation: vi.fn().mockResolvedValue({ sourceId: "page" }),
  };
  const send = readingClient(client, () => true);
  const args = {
    articleId: "a",
    timeZone: "UTC",
    paragraphs: ["Tea & coffee", "Water"],
  };
  await expect(
    send("me", "mutation", "readingPages:prepareSource", args),
  ).resolves.toEqual({ sourceId: "page" });
  await expect(
    send("me", "mutation", "readingPages:prepareSource", args),
  ).resolves.toBeNull();
  expect(client.mutation).toHaveBeenCalledTimes(1);
  expect(client.mutation.mock.calls[0]?.[1]).toEqual({
    articleId: "a",
    timeZone: "UTC",
    paragraphWords: [3, 1],
    sourceKey: expect.any(String),
  });
});
