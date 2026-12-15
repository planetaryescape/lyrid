import { describe, expect, it } from "vitest";
import { articleAddress } from "./articleUrl";
import { nearlyEqual } from "./nearlyEqual";
import { COUNCIL_RANK, modelRank } from "./providers";
import { stronger } from "./sharedCommentary";

describe("articleAddress", () => {
  it("is one address for the links that lead to one page", () => {
    for (const link of [
      "https://www.example.com/post/",
      "http://example.com/post#comments",
      "https://example.com/post?utm_source=mail&fbclid=1&gclid=2&mc_cid=3&msclkid=4&igshid=5&mkt_tok=6&ref_src=tw",
    ])
      expect(articleAddress(link)).toBe("example.com/post");
    expect(articleAddress("https://example.com/post?b=2&a=1")).toBe(
      articleAddress("https://example.com/post?a=1&b=2"),
    );
  });

  it("keeps the parts that name another page", () => {
    expect(articleAddress("https://example.com/post?id=2")).not.toBe(
      articleAddress("https://example.com/post?id=3"),
    );
    expect(articleAddress("https://blog.example.com/post")).not.toBe(
      articleAddress("https://example.com/post"),
    );
  });

  it.each([
    "",
    "upload:abc",
    "text:note",
    "not a link",
  ])("has none for %j", (link) => {
    expect(articleAddress(link)).toBeNull();
  });
});

describe("nearlyEqual", () => {
  const words = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `word${from + i}`).join(" ");

  it("ignores case, spacing and punctuation", () => {
    expect(
      nearlyEqual("One two, three. Four five!", "one two three\nfour  five"),
    ).toBe(true);
  });

  it("holds at 95 of 100 runs and not at 94", () => {
    const text = words(0, 104);
    expect(nearlyEqual(text, words(0, 99))).toBe(true);
    expect(nearlyEqual(text, words(0, 98))).toBe(false);
  });

  it("refuses an excerpt, an unrelated text and texts too short to compare", () => {
    expect(nearlyEqual(words(0, 200), words(0, 100))).toBe(false);
    expect(nearlyEqual(words(0, 100), words(500, 600))).toBe(false);
    expect(nearlyEqual("one two", "one too")).toBe(false);
  });
});

describe("the strength of a reading", () => {
  it("doesn't depend on who serves the model", () => {
    expect(modelRank("anthropic:claude-opus-5-5")).toBe(
      modelRank("openrouter:anthropic/claude-opus-5.5"),
    );
    expect(modelRank("openrouter:~openai/gpt-terra-latest")).toBe(
      modelRank("openrouter:anthropic/claude-sonnet-5.5"),
    );
  });

  it("orders the council, the strongest models, the middle ones and the rest", () => {
    const ranks = [
      COUNCIL_RANK,
      modelRank("openrouter:anthropic/claude-opus-5.5"),
      modelRank("openrouter:anthropic/claude-sonnet-5.5"),
      modelRank("openrouter:anthropic/claude-haiku-5.5"),
    ];
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
    expect(new Set(ranks).size).toBe(4);
    expect(modelRank("openai:a-model-nobody-ranked")).toBe(ranks[3]);
  });

  it("puts the model before the age of the instructions", () => {
    const at = (rank: number, promptVersion: number) => ({
      rank,
      promptVersion,
    });
    expect(stronger(at(3, 1), at(2, 9))).toBe(true);
    expect(stronger(at(2, 9), at(3, 1))).toBe(false);
    expect(stronger(at(2, 2), at(2, 1))).toBe(true);
    expect(stronger(at(2, 1), at(2, 1))).toBe(false);
  });
});
