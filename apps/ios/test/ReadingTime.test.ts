import { describe, expect, it } from "vitest";
import {
  checkpointFields,
  countPageCredit,
  dayInZone,
  emptyPageClock,
  emptySample,
  pageSourceKey,
  tickReading,
  visibleCells,
  type PageSource,
  type VisibleSpan,
} from "../src/features/article/reading/ReadingTimeCore";

const visible = (
  entries: ReadonlyArray<[number, VisibleSpan]>,
): ReadonlyMap<number, VisibleSpan> => new Map(entries);

describe("reading time", () => {
  it("excludes idle and suspended intervals and counts listening as active", () => {
    const start = 1_000;
    let sample = emptySample("visit", start);
    for (const seconds of [2, 89, 93, 95]) {
      sample = tickReading(sample, start + seconds * 1000, start, false);
    }
    expect(sample.visible).toBe(8_000);
    expect(sample.active).toBe(3_000);
    sample = tickReading(sample, start + 97_000, start, true);
    expect(sample.active).toBe(5_000);
  });
});

describe("page credit", () => {
  const at = Date.parse("2024-01-01T12:00:00Z");

  it("keeps title and loose text out of paragraph offsets", () => {
    const source: PageSource = {
      sourceId: "page",
      paragraphWords: [1, 3, 1],
      nativeIndices: [-1, 1, 2],
      nativeWords: [0, 3, 1],
      coverage: "0",
      timeZone: "UTC",
    };
    const sample = emptySample("visit", at);
    const result = countPageCredit(
      emptyPageClock,
      2_000,
      visible([
        [0, { from: 0, to: 1 }],
        [1, { from: 0, to: 1 }],
      ]),
      source,
      sample,
    );
    expect(result.sample.pageCredit?.coverage).toBe("2");
  });

  it("counts only fully visible cells of long paragraphs", () => {
    expect(visibleCells(32, -100, 400, 200)).toEqual({ from: 1, to: 3 });
    expect(visibleCells(9, 0, 100, 100)).toEqual({ from: 0, to: 2 });
  });

  it("credits only new cells within each visit's time budget", () => {
    const source: PageSource = {
      sourceId: "page",
      paragraphWords: [8, 9],
      coverage: "1",
      timeZone: "UTC",
      goalWords: 300,
      pendingGoalDay: "2000-01-01",
      pendingGoalWords: 600,
    };
    const view = visible([
      [0, { from: 0, to: 1 }],
      [1, { from: 0, to: 2 }],
    ]);
    let clock = emptyPageClock;
    let sample = emptySample("first", at);
    let result = countPageCredit(clock, 2_000, view, source, sample);
    clock = result.clock;
    let current = result.source;
    sample = result.sample;
    expect(sample.pageCredit?.coverage).toBe("0");
    expect(sample.pageCredit?.goalWords).toBe(600);
    result = countPageCredit(clock, 1_000, view, current, sample);
    clock = result.clock;
    current = result.source;
    sample = result.sample;
    expect(sample.pageCredit?.coverage).toBe("6");
    expect(current.coverage).toBe("7");

    sample = emptySample("second", at);
    result = countPageCredit(clock, 0, view, current, sample);
    clock = result.clock;
    expect(result.sample.pageCredit).toBeUndefined();
    result = countPageCredit(clock, 5_000, view, current, sample);
    expect(result.sample.pageCredit?.coverage).toBe("0");
  });

  it("uses the scheduled goal for the sample's day", () => {
    const source: PageSource = {
      sourceId: "page",
      paragraphWords: [1],
      coverage: "0",
      timeZone: "UTC",
      goalWords: 300,
      pendingGoalDay: "2030-01-01",
      pendingGoalWords: 600,
    };
    const result = countPageCredit(
      emptyPageClock,
      2_000,
      visible([[0, { from: 0, to: 1 }]]),
      source,
      emptySample("visit", Date.parse("2029-12-31T12:00:00Z")),
    );
    expect(result.sample.pageCredit?.goalWords).toBe(300);
  });

  it("builds checkpoint fields with the page credit and day", () => {
    const source: PageSource = {
      sourceId: "page",
      paragraphWords: [1],
      coverage: "0",
      timeZone: "UTC",
      goalWords: 300,
    };
    const counted = countPageCredit(
      emptyPageClock,
      2_000,
      visible([[0, { from: 0, to: 1 }]]),
      source,
      emptySample("Visit", at),
    );
    const fields = checkpointFields({
      articleId: "article",
      sample: counted.sample,
      percent: 42.5,
      paragraphIndex: 3,
    });
    expect(fields).toMatchObject({
      articleId: "article",
      visitId: "visit",
      startedAt: at,
      activeTimeMs: 0,
      visibleTimeMs: 0,
      timeSpentMs: 0,
      maxScrollPercent: 42.5,
      paragraphIndex: 3,
      finished: false,
    });
    expect(fields.pageCredit).toEqual({
      sourceId: "page",
      coverage: "1",
      visualTimeMs: 2_000,
      timeZone: "UTC",
      goalWords: 300,
    });
  });

  it("computes day keys and page source keys", () => {
    expect(
      dayInZone(Date.parse("2024-01-01T23:30:00Z"), "America/New_York"),
    ).toBe("2024-01-01");
    expect(dayInZone(Date.parse("2024-01-01T23:30:00Z"), "UTC")).toBe(
      "2024-01-01",
    );
    const key = pageSourceKey("One", "<p>One</p>");
    expect(key).toMatch(/^visible-cells-v1:\d+:\d+$/);
    expect(key).toBe(pageSourceKey("One", "<p>One</p>"));
  });
});
