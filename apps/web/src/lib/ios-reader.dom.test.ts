// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { readingClient } from "./ios-reader";

const sanitizeMock = vi.hoisted(() => vi.fn((text: string) => text));
vi.mock("./sanitize", () => ({ sanitizeHtml: sanitizeMock }));

it("only prepares page credit for matching leaf paragraphs", async () => {
  sanitizeMock.mockClear();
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

it("uses native Element.prototype.setHTML when available without invoking DOMPurify", async () => {
  sanitizeMock.mockClear();
  const setHTML = vi.fn(function (
    this: Element,
    html: string,
    _options?: unknown,
  ) {
    this.innerHTML = html;
  });
  Object.defineProperty(Element.prototype, "setHTML", {
    configurable: true,
    value: setHTML,
  });
  try {
    const client = {
      action: vi.fn(),
      query: vi
        .fn()
        .mockResolvedValueOnce("me")
        .mockResolvedValueOnce({
          article: {
            title: "Tea",
            contentHtml: "<p>First line</p><p>Second line</p>",
          },
        })
        .mockResolvedValueOnce("me"),
      mutation: vi.fn().mockResolvedValue({ sourceId: "page" }),
    };
    const send = readingClient(client, () => true);
    await expect(
      send("me", "mutation", "readingPages:prepareSource", {
        articleId: "a",
        timeZone: "UTC",
        paragraphs: ["First line", "Second line"],
      }),
    ).resolves.toEqual({
      sourceId: "page",
      nativeIndices: [0, 1],
      nativeWords: [2, 2],
    });
    expect(setHTML).toHaveBeenCalledOnce();
    expect(sanitizeMock).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(Element.prototype, "setHTML");
  }
});
