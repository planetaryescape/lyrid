import { describe, expect, test } from "bun:test";
import { parseInline, parseMarkdown } from "./markdown";

describe("reading frame markdown subset", () => {
  test("treats raw HTML and non-https links as plain text rather than executable markup", () => {
    const tokens = parseInline(
      'Click <script>alert(1)</script> or <img src=x onerror=alert(1)> and [bad](javascript:alert(1)) and [http](http://example.com) and [good](https://example.com/a)',
    );
    expect(
      tokens.some((t) => t.type === "link" && t.href.startsWith("javascript:")),
    ).toBe(false);
    expect(
      tokens.some((t) => t.type === "link" && t.href.startsWith("http://")),
    ).toBe(false);
    expect(
      tokens.find((t) => t.type === "link"),
    ).toEqual({
      type: "link",
      label: "good",
      href: "https://example.com/a",
    });
    const combinedText = tokens
      .filter((t) => t.type === "text")
      .map((t) => t.value)
      .join("");
    expect(combinedText).toContain("<script>alert(1)</script>");
    expect(combinedText).toContain("bad");
    expect(combinedText).toContain("http");
  });

  test("parses paragraph references, emphasis, inline code, and lists", () => {
    const blocks = parseMarkdown(
      "See **key claim** in *italics* with `code` at ¶12 and ¶4–6.\n\nPoints:\n- First item ¶2\n- Second item [source](https://lyrid.app/doc)",
    );
    expect(blocks.length).toBe(2);
    const first = blocks[0];
    expect(first?.type).toBe("paragraph");
    if (first?.type === "paragraph") {
      expect(first.tokens).toContainEqual({ type: "bold", value: "key claim" });
      expect(first.tokens).toContainEqual({ type: "italic", value: "italics" });
      expect(first.tokens).toContainEqual({ type: "code", value: "code" });
      expect(first.tokens).toContainEqual({
        type: "paragraphRef",
        label: "¶12",
        paragraphIndex: 11,
      });
      expect(first.tokens).toContainEqual({
        type: "paragraphRef",
        label: "¶4–6",
        paragraphIndex: 3,
      });
    }
    const second = blocks[1];
    expect(second?.type).toBe("list");
    if (second?.type === "list") {
      expect(second.items.length).toBe(2);
      expect(second.items[0]).toContainEqual({
        type: "paragraphRef",
        label: "¶2",
        paragraphIndex: 1,
      });
    }
  });
});
