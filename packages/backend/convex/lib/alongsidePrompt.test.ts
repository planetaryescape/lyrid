import { describe, expect, it } from "vitest";
import {
  alreadySaid,
  formatSaidNotes,
  formatUtcDate,
  type SaidNote,
} from "./alongsidePrompt";

const note = (start: number, content = "A note."): SaidNote => ({
  type: "tension",
  anchorText: `anchor ${start}`,
  content,
  start,
  end: start + 10,
});

describe("alreadySaid", () => {
  it("keeps only notes anchored inside the section, in reading order", () => {
    const said = alreadySaid([note(500), note(50), note(5000)], {
      start: 0,
      end: 1000,
    });
    expect(said.map((n) => n.start)).toEqual([50, 500]);
  });

  it("stays within the context budget", () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      note(i, "x".repeat(300)),
    );
    const said = alreadySaid(many, { start: 0, end: 1000 });
    expect(said.length).toBeGreaterThan(0);
    expect(said.length).toBeLessThan(30);
  });
});

describe("formatSaidNotes", () => {
  it("formats notes and returns a fallback when empty", () => {
    expect(formatSaidNotes([])).toBe("Nothing yet.");
    expect(
      formatSaidNotes([
        note(1, "Already pointed out the missing control group."),
      ]),
    ).toContain(
      'On "anchor 1" (tension): Already pointed out the missing control group.',
    );
  });
});

describe("formatUtcDate", () => {
  it("formats timestamps in British English UTC", () => {
    expect(formatUtcDate(Date.UTC(2026, 11, 15))).toBe("15 December 2026");
  });
});
