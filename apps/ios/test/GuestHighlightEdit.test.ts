import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { expect, it } from "@effect/vitest";
import { Effect, Result, Schema, Struct } from "effect";
import {
  applyGuestMark,
  guestMarksInRange,
  GuestHighlightRejected,
  removeGuestMark,
  setGuestParagraphHighlight,
} from "../src/library/GuestHighlightEdit";
import { decodeStory, encodeStoryJson, Story } from "../src/story/StoryCodec";

const fixtures = Schema.decodeSync(Schema.fromJsonString(Schema.Array(Story)))(
  readFileSync(
    new URL("./fixtures/swift-story-library.json", import.meta.url),
    "utf8",
  ),
);
const guest = fixtures[1];
const account = fixtures[2];
if (guest === undefined || account === undefined) {
  throw new Error("Missing synthetic Story fixtures");
}
const guestWire = Schema.encodeSync(Story)(guest);
const guestWith = (fields: Readonly<Record<string, unknown>>) =>
  Schema.decodeSync(Story)({ ...guestWire, ...fields });

it.each([
  { start: 2, end: 4, on: true, expected: [0, 1, 99, 2, 3, 4] },
  { start: 0, end: 1, on: false, expected: [99] },
  { start: 1, end: 1, on: false, expected: [0, 99] },
  { start: 6, end: 6, on: true, expected: [0, 1, 99, 6] },
])(
  "sets the inclusive span $start through $end to $on without changing anything else",
  ({ start, end, on, expected }) => {
    const story = guestWith({ marks: [0, 1, 99] });
    const before = Schema.encodeSync(Story)(story);
    const edited = Result.getOrThrow(
      setGuestParagraphHighlight(story, { start, end, on }),
    );
    expect(edited).not.toBe(story);
    expect(edited.marks).toEqual(new Set(expected));
    expect(Struct.omit(edited, ["marks"])).toEqual(
      Struct.omit(story, ["marks"]),
    );
    expect(edited.ink).toBe(story.ink);
    expect(edited.notes).toBe(story.notes);
    expect(edited.paragraphs).toBe(story.paragraphs);
    expect(edited.looks).toBe(story.looks);
    expect(Schema.encodeSync(Story)(story)).toEqual(before);
    expect(
      Result.getOrThrow(setGuestParagraphHighlight(edited, { start, end, on })),
    ).toBe(edited);
  },
);

it.each([
  { start: -1, end: 2 },
  { start: 0, end: -1 },
  { start: 0.5, end: 2 },
  { start: 0, end: 2.5 },
  { start: Number.NaN, end: 2 },
  { start: 0, end: Number.NaN },
  { start: Number.POSITIVE_INFINITY, end: 2 },
  { start: 0, end: Number.POSITIVE_INFINITY },
  { start: 0, end: Number.MAX_SAFE_INTEGER + 1 },
  { start: 3, end: 2 },
  { start: 0, end: 7 },
])(
  "rejects invalid span $start through $end before making any edit",
  (span) => {
    const before = Schema.encodeSync(Story)(guest);
    for (const on of [true, false]) {
      expect(setGuestParagraphHighlight(guest, { ...span, on })).toEqual(
        Result.fail(new GuestHighlightRejected({ reason: "invalid_span" })),
      );
    }
    expect(Schema.encodeSync(Story)(guest)).toEqual(before);
  },
);

it("rejects an empty story without changing legacy marks", () => {
  const story = guestWith({ paragraphs: [], marks: [99] });
  expect(
    setGuestParagraphHighlight(story, { start: 0, end: 0, on: false }),
  ).toEqual(
    Result.fail(new GuestHighlightRejected({ reason: "invalid_span" })),
  );
  expect(story.marks).toEqual(new Set([99]));
});

it.each([
  { accountID: "PRIVATE account" },
  { accountID: "" },
  { scripture: { reference: "PRIVATE reference", displayVersionId: 0 } },
  { scripture: { reference: "PRIVATE reference" } },
  { remoteID: "" },
  { bookPart: "PRIVATE unit" },
  { sync: Schema.encodeSync(Story)(account).sync },
  { pageSource: Schema.encodeSync(Story)(account).pageSource },
  { stamp: { automatic: false } },
  { feed: { _id: "PRIVATE feed", title: "PRIVATE feed", isActive: true } },
  { parted: true },
])(
  "rejects attached, restricted and separated copies without exposing text",
  (fields) => {
    const story = guestWith(fields);
    const before = Schema.encodeSync(Story)(story);
    for (const on of [true, false]) {
      const result = setGuestParagraphHighlight(story, {
        start: 0,
        end: 1,
        on,
      });
      expect(result).toEqual(
        Result.fail(new GuestHighlightRejected({ reason: "ineligible_story" })),
      );
      expect(inspect(result, { depth: null })).not.toContain("PRIVATE");
      expect(JSON.stringify(result)).not.toContain(story.paragraphs[0]);
    }
    expect(Schema.encodeSync(Story)(story)).toEqual(before);
  },
);

it("keeps adjacent table cells independent and accepts an explicitly unseparated guest", () => {
  const cell = {
    block: { cell: { row: 0, column: 0, header: false } },
    spans: [],
    before: [],
    after: [],
  };
  const story = guestWith({
    parted: false,
    marks: [],
    looks: {
      "5": cell,
      "6": { ...cell, block: { cell: { row: 0, column: 1, header: false } } },
    },
  });
  const edited = Result.getOrThrow(
    setGuestParagraphHighlight(story, { start: 5, end: 5, on: true }),
  );
  expect(edited.marks).toEqual(new Set([5]));
  expect(edited.looks).toBe(story.looks);
});

it("applies, recolours and removes a selected word mark without touching other marks", () => {
  const story = guestWith({ ink: [] });
  const marked = Result.getOrThrow(
    applyGuestMark(story, {
      paragraphIndex: 2,
      start: 0,
      length: 1,
      kind: "highlight",
      color: "blue",
    }),
  );
  expect(marked).not.toBe(story);
  expect(marked.ink?.size).toBe(1);
  const created = Array.from(marked.ink?.values() ?? [])[0];
  expect(created).toMatchObject({
    paragraph: 2,
    text: "a",
    offset: 0,
    kind: "highlight",
    color: "blue",
    imported: false,
  });
  expect(marked.paragraphs).toBe(story.paragraphs);
  expect(marked.notes).toBe(story.notes);
  expect(marked.marks).toBe(story.marks);
  expect(
    Array.from(guestMarksInRange(marked.ink, 2, 0, 1, "highlight")),
  ).toHaveLength(1);

  const recoloured = Result.getOrThrow(
    applyGuestMark(marked, {
      paragraphIndex: 2,
      start: 0,
      length: 1,
      kind: "highlight",
      color: "yellow",
    }),
  );
  expect(recoloured.ink?.size).toBe(1);
  expect(Array.from(recoloured.ink?.values() ?? [])[0]?.color).toBe("yellow");
  expect(
    Result.getOrThrow(
      applyGuestMark(recoloured, {
        paragraphIndex: 2,
        start: 0,
        length: 1,
        kind: "highlight",
        color: "yellow",
      }),
    ),
  ).toBe(recoloured);

  const underlined = Result.getOrThrow(
    applyGuestMark(recoloured, {
      paragraphIndex: 2,
      start: 0,
      length: 1,
      kind: "underline",
      color: "cobalt",
    }),
  );
  expect(underlined.ink?.size).toBe(2);
  const removed = Result.getOrThrow(
    removeGuestMark(underlined, {
      paragraphIndex: 2,
      start: 0,
      length: 1,
      kind: "highlight",
    }),
  );
  expect(removed.ink?.size).toBe(1);
  expect(Array.from(removed.ink?.values() ?? [])[0]?.kind).toBe("underline");
});

it.each<{ kind: "highlight" | "underline"; color: string }>([
  { kind: "highlight", color: "cobalt" },
  { kind: "underline", color: "yellow" },
  { kind: "highlight", color: "purple" },
])(
  "rejects a colour that does not fit the mark kind ($kind $color)",
  ({ kind, color }) => {
    const result = applyGuestMark(guest, {
      paragraphIndex: 0,
      start: 0,
      length: 4,
      kind,
      color,
    });
    expect(result).toEqual(
      Result.fail(new GuestHighlightRejected({ reason: "invalid_span" })),
    );
  },
);

it("rejects marks with empty, out of bounds or surrogate-splitting ranges", () => {
  const text = guest.paragraphs[0] ?? "";
  const emoji = text.indexOf("👋");
  for (const range of [
    { start: 0, length: 0 },
    { start: 0, length: 99 },
    { start: emoji + 1, length: 1 },
    { start: emoji, length: 1 },
  ]) {
    expect(
      applyGuestMark(guest, {
        paragraphIndex: 0,
        ...range,
        kind: "highlight",
        color: "blue",
      }),
    ).toEqual(
      Result.fail(new GuestHighlightRejected({ reason: "invalid_span" })),
    );
  }
});

it.effect(
  "round-trips edited legacy marks while retaining UTF-16 ink, notes and all other fields",
  () =>
    Effect.gen(function* () {
      const story = guestWith({ marks: [0, 1, 99] });
      const edited = Result.getOrThrow(
        setGuestParagraphHighlight(story, {
          start: 0,
          end: 2,
          on: false,
        }),
      );
      const restored = yield* decodeStory(yield* encodeStoryJson(edited));
      expect(restored).toEqual(Struct.assign(story, { marks: new Set([99]) }));
    }),
);
