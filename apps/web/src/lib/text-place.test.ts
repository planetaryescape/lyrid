import { describe, expect, it } from "vitest";
import { textProgress } from "./text-place";

const lines = Array.from(
  { length: 400 },
  (_, i) => `Line ${i} of the essay adds fact ${i * 3}.`,
);
const content = lines.join("\n\n");
const at = (line: number) => content.indexOf(lines[line]) / content.length;

describe("textProgress", () => {
  it("says how far through the text a paragraph starts, whatever the page height says", () => {
    expect(textProgress(content, lines[300], 0.1)).toBe(at(300));
    expect(textProgress(content, lines[2], 0.9)).toBe(at(2));
  });

  it("matches a paragraph whose spaces differ from the text", () => {
    const shown = `  Line 250\n of the   essay adds fact 750. `;
    expect(textProgress(content, shown, 0)).toBe(at(250));
  });

  it("takes the match nearest the scroll place when a paragraph repeats", () => {
    const repeated = [
      "Part one",
      ...lines.slice(0, 200),
      "Part one",
      ...lines.slice(200),
    ].join("\n\n");
    const second = repeated.lastIndexOf("Part one") / repeated.length;
    expect(textProgress(repeated, "Part one", 0.05)).toBe(0);
    expect(textProgress(repeated, "Part one", 0.6)).toBe(second);
  });

  it("keeps the scroll place when the paragraph is not in the text", () => {
    expect(textProgress(content, "A caption (not in the text).", 0.42)).toBe(
      0.42,
    );
    expect(textProgress(content, "   ", 0.42)).toBe(0.42);
    expect(textProgress("", lines[3], 0.42)).toBe(0.42);
  });
});
