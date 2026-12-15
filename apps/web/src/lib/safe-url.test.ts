import { describe, expect, it } from "vitest";
import { safeHttpUrl } from "./safe-url";

describe("safeHttpUrl", () => {
  it("accepts valid http and https URLs", () => {
    expect(safeHttpUrl("https://example.com/post?a=1")).toBe(
      "https://example.com/post?a=1",
    );
    expect(safeHttpUrl("  http://example.org/path  ")).toBe(
      "http://example.org/path",
    );
  });

  it.each([
    null,
    undefined,
    "",
    "   ",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://example.com/123",
    "/relative/path",
    "//protocol-relative.example",
    "not a url",
  ])("rejects unsafe or invalid URL %j", (input) => {
    expect(safeHttpUrl(input)).toBeNull();
  });
});
