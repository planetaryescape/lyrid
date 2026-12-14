import { describe, expect, it } from "vitest";
import {
  beyondImportPass,
  MAX_ARTICLE_CHARS,
  sectionPastImportAt,
  sectionRanges,
  sectionToQueueFrom,
} from "./readingSections";

const text = Array.from(
  { length: 800 },
  (_, i) => `Claim ${i} holds in this setting.`,
).join(" ");

describe("sectionRanges", () => {
  it("says where each section sits in the text", () => {
    const ranges = sectionRanges(text);
    expect(ranges.length).toBeGreaterThan(3);
    for (const section of ranges)
      expect(text.slice(section.start, section.end)).toBe(section.text);
    expect(ranges.map((s) => s.index)).toEqual(ranges.map((_, i) => i));
  });

  it("keeps offsets exact when a section begins with whitespace", () => {
    const padded = `\n\n  ${text}`;
    for (const section of sectionRanges(padded))
      expect(padded.slice(section.start, section.end)).toBe(section.text);
  });
});

describe("sectionToQueueFrom", () => {
  const ranges = sectionRanges(text);
  const at = (offset: number) => offset / text.length;

  it("waits until the reader is 40% through the section", () => {
    const [first] = ranges;
    const size = first.end - first.start;
    expect(
      sectionToQueueFrom(ranges, at(first.start + size * 0.2), text.length),
    ).toBeNull();
    expect(
      sectionToQueueFrom(ranges, at(first.start + size * 0.45), text.length),
    ).toBe(0);
  });

  it("names the section being read, so only the one after it is asked for", () => {
    const third = ranges[2];
    const size = third.end - third.start;
    expect(
      sectionToQueueFrom(ranges, at(third.start + size * 0.6), text.length),
    ).toBe(2);
  });

  it("has nothing to queue in the last section or a single-section text", () => {
    const last = ranges[ranges.length - 1];
    expect(
      sectionToQueueFrom(ranges, at(last.start + 10), text.length),
    ).toBeNull();
    expect(sectionToQueueFrom(ranges, 1, text.length)).toBeNull();
    const short = sectionRanges("A short piece.");
    expect(sectionToQueueFrom(short, 0.9, 14)).toBeNull();
  });
});

describe("an article longer than the import pass reads", () => {
  const long = Array.from(
    { length: 6_200 },
    (_, i) => `Claim ${i} holds in this setting.`,
  ).join(" ");

  it("is sectioned to its end, so the tail has sections of its own", () => {
    expect(long.length).toBeGreaterThan(200_000);
    const ranges = sectionRanges(long);
    expect(ranges.at(-1)?.end).toBe(long.length);
    expect(ranges.filter((s) => s.start >= MAX_ARTICLE_CHARS).length).toBe(5);
    expect(
      ranges.every(
        (s) => beyondImportPass(s, null) === s.end > MAX_ARTICLE_CHARS,
      ),
    ).toBe(true);
  });

  it("queues each tail section as the reader nears it", () => {
    const ranges = sectionRanges(long);
    const tail = ranges.at(-2);
    expect(tail).toBeDefined();
    const at =
      (tail?.start ?? 0) + ((tail?.end ?? 0) - (tail?.start ?? 0)) * 0.6;
    expect(sectionToQueueFrom(ranges, at / long.length, long.length)).toBe(
      ranges.length - 2,
    );
  });

  it("names the section at the reader's place only past what the import pass read", () => {
    const ranges = sectionRanges(long);
    const share = (offset: number) => offset / long.length;
    const straddling = ranges.find(
      (s) => s.start < MAX_ARTICLE_CHARS && s.end > MAX_ARTICLE_CHARS,
    );
    expect(straddling).toBeDefined();
    expect(sectionPastImportAt(long, 0)).toBeNull();
    expect(sectionPastImportAt(long, share(MAX_ARTICLE_CHARS - 1))).toBeNull();
    expect(sectionPastImportAt(long, share(MAX_ARTICLE_CHARS + 1))).toBe(
      straddling?.index,
    );
    expect(sectionPastImportAt(long, 1)).toBe(ranges.length - 1);
    expect(sectionPastImportAt(long, 7)).toBe(ranges.length - 1);
    expect(sectionPastImportAt(long, Number.NaN)).toBeNull();
    expect(sectionPastImportAt(text, 1)).toBeNull();
  });

  it("treats a section a finished pass drew on as read", () => {
    const [last] = sectionRanges(long).slice(-1);
    expect(beyondImportPass(last, { contextHash: "h" })).toBe(false);
    expect(beyondImportPass(last, {})).toBe(true);
  });
});

describe("a text with a section longer than one reading shows", () => {
  const lines = (count: number, length: number) =>
    Array.from({ length: count }, () =>
      "claim ".repeat(length).slice(0, length - 1),
    ).join("\n");
  const earlyCuts = lines(16, 26_250);
  const huge = Array.from(
    { length: 46_000 },
    (_, i) => `Claim ${i} holds in this setting.`,
  ).join(" ");
  const whole = (content: string) => {
    const ranges = sectionRanges(content);
    for (const section of ranges)
      expect(content.slice(section.start, section.end)).toBe(section.text);
    expect(ranges[0].start).toBe(0);
    expect(ranges.at(-1)?.end).toBe(content.length);
    for (const [i, section] of ranges.entries())
      expect(content.slice(ranges[i - 1]?.end ?? 0, section.start).trim()).toBe(
        "",
      );
    return ranges;
  };

  it("cuts what is left after eleven sections again when it is too long", () => {
    expect(earlyCuts.length).toBe(419_999);
    const ranges = whole(earlyCuts);
    expect(ranges).toHaveLength(13);
    expect(ranges.slice(0, 12).map((s) => s.end)).toEqual(
      Array.from({ length: 12 }, (_, i) => (i + 1) * 26_250 - 1),
    );
    expect(Math.max(...ranges.map((s) => s.text.length))).toBeLessThanOrEqual(
      MAX_ARTICLE_CHARS,
    );
    expect(sectionPastImportAt(earlyCuts, 1)).toBe(12);
    expect(sectionToQueueFrom(ranges, 0.74, earlyCuts.length)).toBe(11);
  });

  it("uses more than twelve sections when twelve would each be too long", () => {
    expect(huge.length).toBeGreaterThan(12 * MAX_ARTICLE_CHARS);
    const ranges = whole(huge);
    expect(ranges.length).toBeGreaterThan(12);
    expect(Math.max(...ranges.map((s) => s.text.length))).toBeLessThanOrEqual(
      MAX_ARTICLE_CHARS,
    );
  });

  it("keeps twelve sections when the last one fits", () => {
    const ranges = whole(lines(16, 24_000));
    expect(ranges).toHaveLength(12);
    expect(ranges.at(-1)?.text.length).toBe(MAX_ARTICLE_CHARS - 1);
  });
});
