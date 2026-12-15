// @vitest-environment happy-dom
import DOMPurify from "dompurify";
import { afterEach, expect, it, vi } from "vitest";
import { FORBID_ARTICLE_TAGS, sanitizeHtml } from "./sanitize";

afterEach(() => {
  vi.restoreAllMocks();
});

it("registers the afterSanitizeAttributes hook once and hardens links and images", () => {
  let registered: ((node: Element) => void) | undefined;
  vi.spyOn(DOMPurify, "addHook").mockImplementation((_entry, cb) => {
    registered = cb as (node: Element) => void;
  });
  const sanitizeSpy = vi
    .spyOn(DOMPurify, "sanitize")
    .mockImplementation((html) => String(html));

  sanitizeHtml("<p>One</p>");
  sanitizeHtml("<p>Two</p>");

  expect(sanitizeSpy).toHaveBeenCalledWith(
    "<p>One</p>",
    expect.objectContaining({
      FORBID_TAGS: FORBID_ARTICLE_TAGS,
      RETURN_TRUSTED_TYPE: false,
    }),
  );
  expect(registered).toBeTypeOf("function");

  const anchor = document.createElement("a");
  anchor.setAttribute("href", "https://example.com");
  anchor.setAttribute("target", "_blank");
  anchor.setAttribute("rel", "opener");
  registered?.(anchor);
  expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");

  const image = document.createElement("img");
  image.setAttribute("src", "https://example.com/pic.png");
  registered?.(image);
  expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(image.getAttribute("loading")).toBe("lazy");
  expect(image.getAttribute("decoding")).toBe("async");
});
