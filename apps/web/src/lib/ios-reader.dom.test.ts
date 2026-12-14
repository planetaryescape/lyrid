// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { readingClient } from "./ios-reader";

vi.mock("./sanitize", () => ({ sanitizeHtml: (text: string) => text }));

it("only prepares page credit for matching leaf paragraphs", async () => {
  const client = {
    action: vi.fn(),
    query: vi
      .fn()
      .mockResolvedValueOnce("me")
      .mockResolvedValueOnce({
        article: {
          title: "Tea",
          contentHtml:
            "<h1>Tea</h1><div>Loose</div><blockquote><p>Tea &amp; coffee</p></blockquote><p>Water</p>",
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
    paragraphs: ["Loose", "Tea & coffee", "Water"],
  };
  await expect(
    send("me", "mutation", "readingPages:prepareSource", args),
  ).resolves.toEqual({
    sourceId: "page",
    nativeIndices: [-1, 1, 2],
    nativeWords: [0, 3, 1],
  });
  await expect(
    send("me", "mutation", "readingPages:prepareSource", args),
  ).resolves.toBeNull();
  expect(client.mutation).toHaveBeenCalledTimes(1);
  expect(client.mutation.mock.calls[0]?.[1]).toEqual({
    articleId: "a",
    timeZone: "UTC",
    paragraphWords: [1, 3, 1],
    sourceKey: expect.any(String),
  });
});
