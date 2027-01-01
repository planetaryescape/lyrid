import { expect, it } from "@effect/vitest";
import { Result, Schema } from "effect";
import {
  GuestNarrationRejected,
  planGuestNarration,
} from "../src/playback/GuestNarrationSource";
import { Story } from "../src/story/StoryCodec";

const guest = Schema.decodeSync(Story)({
  id: "00000000-0000-0000-0000-000000000125",
  title: "PRIVATE title",
  url: "https://example.invalid/private",
  paragraphs: [" First 😀 line. ", "", " \n ", "Last line."],
  position: 3,
  audioPosition: 0,
  finished: false,
  favorite: false,
  marks: [],
  notes: { "0": "PRIVATE note" },
  summary: "PRIVATE summary",
});

it("plans only canonical paragraphs and keeps their original indices and UTF-16 text", () => {
  expect(planGuestNarration(guest)).toEqual(
    Result.succeed({
      storyId: guest.id,
      paragraphs: [
        { index: 0, text: " First 😀 line. " },
        { index: 1, text: "" },
        { index: 2, text: " \n " },
        { index: 3, text: "Last line." },
      ],
      startIndex: 3,
    }),
  );
  expect(guest.position).toBe(3);
  expect(guest.audioPosition).toBe(0);
});

it("keeps the same guest plan when parted is false or absent", () => {
  expect(planGuestNarration(Story.make({ ...guest, parted: false }))).toEqual(
    planGuestNarration(guest),
  );
});

it.each([
  { position: 3, audioPosition: 1, startIndex: 1 },
  { position: 1, audioPosition: 3, startIndex: 3 },
  { position: 2, audioPosition: 0, startIndex: 2 },
  { position: 0, audioPosition: 0, startIndex: 0 },
  { position: 20, audioPosition: 0, startIndex: 3 },
  { position: 1, audioPosition: 20, startIndex: 3 },
])(
  "resumes at $startIndex for visual $position and audio $audioPosition without changing either",
  ({ position, audioPosition, startIndex }) => {
    const story = Story.make({ ...guest, position, audioPosition });
    expect(Result.getOrThrow(planGuestNarration(story)).startIndex).toBe(
      startIndex,
    );
    expect(story.position).toBe(position);
    expect(story.audioPosition).toBe(audioPosition);
  },
);

it.each([
  { source: { accountID: "PRIVATE account" }, reason: "account" },
  {
    source: { accountID: "PRIVATE account", parted: true },
    reason: "account",
  },
  {
    source: {
      scripture: { reference: "PRIVATE passage", displayVersionId: 0 },
    },
    reason: "restricted",
  },
  {
    source: {
      scripture: { reference: "PRIVATE passage", displayVersionId: 0 },
      parted: true,
    },
    reason: "restricted",
  },
  {
    source: { scripture: { reference: "PRIVATE passage" } },
    reason: "scripture",
  },
  {
    source: { scripture: { reference: "PRIVATE passage" }, parted: true },
    reason: "scripture",
  },
  { source: { parted: true }, reason: "ambiguous" },
  { source: { remoteID: "PRIVATE remote" }, reason: "ambiguous" },
  { source: { remoteID: "" }, reason: "ambiguous" },
  { source: { bookPart: "PRIVATE chapter" }, reason: "ambiguous" },
  {
    source: {
      sync: {
        article: "PRIVATE article",
        notes: {},
        noteIDs: {},
        marks: {},
        answers: {},
        answerIDs: {},
        otherMarks: [],
        favorite: false,
        saved: false,
        finished: false,
        position: 0,
        visit: guest.id,
        started: 0,
      },
    },
    reason: "ambiguous",
  },
  {
    source: {
      pageSource: {
        sourceId: "PRIVATE source",
        paragraphWords: [2],
        coverage: "PRIVATE coverage",
        timeZone: "UTC",
      },
    },
    reason: "ambiguous",
  },
  { source: { stamp: { automatic: false } }, reason: "ambiguous" },
  {
    source: {
      feed: { _id: "PRIVATE feed", title: "PRIVATE feed", isActive: true },
    },
    reason: "ambiguous",
  },
] satisfies ReadonlyArray<{
  source: Record<string, unknown>;
  reason: GuestNarrationRejected["reason"];
}>)(
  "refuses $reason sources without private diagnostics",
  ({ source, reason }) => {
    const story = Schema.decodeSync(Story)({
      ...Schema.encodeSync(Story)(guest),
      paragraphs: ["PRIVATE paragraph"],
      ...source,
    });
    const result = planGuestNarration(story);
    expect(result).toEqual(Result.fail(new GuestNarrationRejected({ reason })));
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  },
);

it("refuses an empty guest document rather than producing an unusable start index", () => {
  expect(planGuestNarration(Story.make({ ...guest, paragraphs: [] }))).toEqual(
    Result.fail(new GuestNarrationRejected({ reason: "empty" })),
  );
});

it("preserves a legacy all-blank array rather than treating it as empty", () => {
  expect(
    planGuestNarration(Story.make({ ...guest, paragraphs: ["", " \t\n "] })),
  ).toEqual(
    Result.succeed({
      storyId: guest.id,
      paragraphs: [
        { index: 0, text: "" },
        { index: 1, text: " \t\n " },
      ],
      startIndex: 1,
    }),
  );
});
