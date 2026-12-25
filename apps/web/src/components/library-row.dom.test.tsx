// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatBookParts,
  formatLibraryMeta,
  formatShortDate,
  LibraryThumbnail,
  libraryFilterFromUrl,
  matchesLibraryFilter,
  safeThumbnailUrl,
} from "./library-row";

describe("library-row helpers", () => {
  it("parses type filters from URL safely", () => {
    expect(libraryFilterFromUrl(null)).toBe("all");
    expect(libraryFilterFromUrl("articles")).toBe("articles");
    expect(libraryFilterFromUrl("books")).toBe("books");
    expect(libraryFilterFromUrl("unknown")).toBe("all");
  });

  it("matches articles, PDFs, and books against filters", () => {
    expect(matchesLibraryFilter("book", "all")).toBe(true);
    expect(matchesLibraryFilter("book", "books")).toBe(true);
    expect(matchesLibraryFilter("book", "articles")).toBe(false);
    expect(matchesLibraryFilter("article", "articles")).toBe(true);
    expect(matchesLibraryFilter("pdf", "articles")).toBe(true);
    expect(matchesLibraryFilter("article", "books")).toBe(false);
  });

  it("allows only HTTPS or root-relative thumbnail URLs", () => {
    expect(safeThumbnailUrl("https://example.org/og.jpg")).toBe(
      "https://example.org/og.jpg",
    );
    expect(safeThumbnailUrl("/covers/book.png")).toBe("/covers/book.png");
    expect(safeThumbnailUrl("http://example.org/og.jpg")).toBeUndefined();
    expect(safeThumbnailUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeThumbnailUrl("//evil.example/og.jpg")).toBeUndefined();
    expect(safeThumbnailUrl("")).toBeUndefined();
  });

  it("formats short dates and book progress cleanly", () => {
    const now = new Date("2026-12-25T12:00:00Z");
    expect(formatShortDate(Date.UTC(2026, 9, 14), now)).toBe("Oct 14");
    expect(formatShortDate(Date.UTC(2024, 2, 3), now)).toBe("Mar 2024");
    expect(formatShortDate(undefined, now)).toBeUndefined();

    expect(
      formatBookParts(
        { finishedThrough: 2, furthestUnit: 3, unitCount: 21 },
        21,
      ),
    ).toBe("Part 4 of 21");
    expect(
      formatBookParts(
        { finishedThrough: -1, furthestUnit: -1, unitCount: 21 },
        21,
      ),
    ).toBe("21 parts");
  });

  it("deduplicates metadata and includes author, source, length, date, and state", () => {
    expect(
      formatLibraryMeta({
        kind: "article",
        author: "Ada Lovelace",
        source: "notes.example.org",
        minutes: 8,
        publishedAt: Date.UTC(2024, 5, 1),
        reading: true,
      }),
    ).toBe("Ada Lovelace · notes.example.org · 8 min · Jun 2024 · Reading");

    expect(
      formatLibraryMeta({
        kind: "book",
        author: "Thorsten Ball",
        bookProgress: { finishedThrough: 1, furthestUnit: 4, unitCount: 21 },
        reading: true,
      }),
    ).toBe("Book · Thorsten Ball · Part 5 of 21 · Reading");
  });
});

describe("LibraryThumbnail", () => {
  let root: Root;

  beforeEach(() => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("renders a lazy no-referrer OG image and hides cleanly on load error", async () => {
    await act(async () =>
      root.render(
        <LibraryThumbnail
          imageUrl="https://cdn.example.org/hero.png"
          kind="article"
          title="An Essay"
        />,
      ),
    );
    const img = document.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("https://cdn.example.org/hero.png");
    expect(img?.getAttribute("loading")).toBe("lazy");
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");

    await act(async () => {
      img?.dispatchEvent(new Event("error"));
    });
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows a quiet book fallback icon when a book has no cover image", async () => {
    await act(async () =>
      root.render(
        <LibraryThumbnail kind="book" title="Writing An Interpreter" />,
      ),
    );
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("svg")).not.toBeNull();
  });
});
