import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { expect, it } from "@effect/vitest";
import { Redacted, Result, Schema } from "effect";
import {
  GuestMapRejected,
  projectGuestMapSource,
} from "../src/library/GuestMapSource";
import { Story } from "../src/story/StoryCodec";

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

const localThread = {
  id: "synthetic-local-thread",
  mode: "ask",
  selection: "PRIVATE selection",
  paragraph: 2,
  turns: [{ role: "assistant", content: "PRIVATE assistant answer" }],
  onDevice: false,
  localOnly: true,
  kept: false,
  dirty: false,
};

it("projects the Swift guest fixture without changing text, indices or the stored story", () => {
  const before = Schema.encodeSync(Story)(guest);
  const source = Redacted.value(
    Result.getOrThrow(projectGuestMapSource(guest)),
  );
  expect(source.storyId).toBe(guest.id);
  expect(source.paragraphs.map((row) => [row.index, row.body])).toEqual([
    [0, "Boil the clear 👋 water and wait."],
    [1, "𝄞 Tea tea tea"],
    [2, "a  b a\nb"],
    [3, "cafe\u0301 日本 isn’t"],
    [4, "if x {\n  y\n}"],
    [5, "Pot"],
    [6, "Black"],
  ]);
  expect(source.paragraphs[0]).toEqual({
    index: 0,
    body: guest.paragraphs[0],
    keptAnswer: "An on-device answer.",
    assistantTranscripts: [],
    highlighted: true,
    landmark: true,
  });
  expect(source.paragraphs[1]).toEqual({
    index: 1,
    body: guest.paragraphs[1],
    note: "Second lowercase tea after astral clef",
    assistantTranscripts: [["An infusion of leaves."]],
    highlighted: true,
    landmark: true,
  });
  expect(source.paragraphs.map((row) => row.highlighted)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(Schema.encodeSync(Story)(guest)).toEqual(before);
});

it.each([
  { fields: { accountID: "PRIVATE account" }, reason: "account" },
  { fields: { accountID: "" }, reason: "account" },
  {
    fields: {
      scripture: { reference: "PRIVATE reference", displayVersionId: 0 },
    },
    reason: "restricted",
  },
  {
    fields: { scripture: { reference: "PRIVATE reference" } },
    reason: "scripture",
  },
  { fields: { remoteID: "" }, reason: "ambiguous" },
  { fields: { bookPart: "PRIVATE unit" }, reason: "ambiguous" },
  {
    fields: { sync: Schema.encodeSync(Story)(account).sync },
    reason: "ambiguous",
  },
  {
    fields: { pageSource: Schema.encodeSync(Story)(account).pageSource },
    reason: "ambiguous",
  },
  { fields: { stamp: { automatic: false } }, reason: "ambiguous" },
  {
    fields: {
      feed: { _id: "PRIVATE feed", title: "PRIVATE feed", isActive: true },
    },
    reason: "ambiguous",
  },
  { fields: { parted: true }, reason: "ambiguous" },
] satisfies ReadonlyArray<{
  fields: Readonly<Record<string, unknown>>;
  reason: GuestMapRejected["reason"];
}>)(
  "refuses $reason parents without retaining their contents",
  ({ fields, reason }) => {
    const result = projectGuestMapSource(guestWith(fields));
    expect(result).toEqual(Result.fail(new GuestMapRejected({ reason })));
    expect(inspect(result, { depth: null })).not.toContain("PRIVATE");
    expect(JSON.stringify(result)).not.toContain(guest.paragraphs[0]);
  },
);

it("refuses the complete account scripture fixture before projecting any of its sources", () => {
  expect(projectGuestMapSource(account)).toEqual(
    Result.fail(new GuestMapRejected({ reason: "account" })),
  );
});

it("keeps body, note, answer and assistant transcripts separate and preserves assistant text verbatim", () => {
  const story = guestWith({
    notes: { "2": "PRIVATE note" },
    keptAnswers: { "2": "PRIVATE kept answer" },
    threads: [
      {
        ...localThread,
        planRegistration: "PRIVATE registration",
        model: "PRIVATE model",
        question: "PRIVATE question",
        asked: "PRIVATE draft question",
        selection: "PRIVATE selection",
        turns: [
          { role: "user", content: "PRIVATE user turn" },
          { role: "assistant", content: "\u0085 First answer \uFEFF" },
          { role: "system", content: "PRIVATE system turn" },
          { role: "assistant", content: "Second answer\n " },
        ],
      },
      { ...localThread, id: "another-local-thread" },
    ],
  });
  const source = Redacted.value(
    Result.getOrThrow(projectGuestMapSource(story)),
  );
  expect(source.paragraphs[2]).toMatchObject({
    body: "a  b a\nb",
    note: "PRIVATE note",
    keptAnswer: "PRIVATE kept answer",
    assistantTranscripts: [
      ["\u0085 First answer \uFEFF", "Second answer\n "],
      ["PRIVATE assistant answer"],
    ],
  });
  const serialized = JSON.stringify(source);
  for (const excluded of [
    "PRIVATE registration",
    "PRIVATE model",
    "PRIVATE question",
    "PRIVATE draft question",
    "PRIVATE selection",
    "PRIVATE user turn",
    "PRIVATE system turn",
  ])
    expect(serialized).not.toContain(excluded);
});

it("distinguishes highlight, note, answer, kept-thread and unkept-thread landmarks", () => {
  const story = guestWith({
    marks: [0, 99],
    ink: [
      "11111111-1111-4111-8111-111111111111",
      {
        id: "11111111-1111-4111-8111-111111111111",
        paragraph: 6,
        text: "PRIVATE ink text",
        offset: 0,
        kind: "highlight",
        color: "yellow",
        imported: false,
        pieces: [
          { paragraph: 1, offset: 0, length: 1 },
          { paragraph: 99, offset: 0, length: 1 },
        ],
      },
    ],
    notes: { "2": "", "99": "PRIVATE orphan note" },
    keptAnswers: { "3": "", "99": "PRIVATE orphan answer" },
    threads: [
      { ...localThread, paragraph: 4, kept: true, turns: [] },
      { ...localThread, id: "unkept", paragraph: 5 },
    ],
  });
  const source = Redacted.value(
    Result.getOrThrow(projectGuestMapSource(story)),
  );
  expect(
    source.paragraphs.map((row) => [row.index, row.highlighted, row.landmark]),
  ).toEqual([
    [0, true, true],
    [1, true, true],
    [2, false, true],
    [3, false, true],
    [4, false, true],
    [5, false, false],
    [6, false, false],
  ]);
  expect(source.paragraphs[4]?.assistantTranscripts).toEqual([]);
  expect(source.paragraphs[5]?.assistantTranscripts).toEqual([
    ["PRIVATE assistant answer"],
  ]);
  expect(source.paragraphs[2]?.note).toBe("");
  expect(source.paragraphs[3]?.keptAnswer).toBe("");
  expect(JSON.stringify(source)).not.toContain("PRIVATE orphan");
  expect(JSON.stringify(source)).not.toContain("PRIVATE ink");
});

it.each([
  { case: "unknown local ownership", fields: { localOnly: null } },
  {
    case: "on-device without local ownership",
    fields: { localOnly: null, onDevice: true },
  },
  { case: "explicitly nonlocal", fields: { localOnly: false } },
  { case: "remote even if locally labelled", fields: { remoteID: "" } },
  {
    case: "annotation copy",
    fields: { annotation: { id: "PRIVATE annotation", type: "fallacy" } },
  },
  { case: "article conversation", fields: { mode: "article" } },
  { case: "summary conversation", fields: { inSummary: true } },
  { case: "unplaced conversation", fields: { paragraph: null } },
  { case: "out-of-range conversation", fields: { paragraph: 7 } },
])("excludes $case from both search sources and landmarks", ({ fields }) => {
  const story = guestWith({
    marks: [],
    ink: [],
    notes: {},
    keptAnswers: {},
    threads: [{ ...localThread, kept: true, ...fields }],
  });
  const source = Redacted.value(
    Result.getOrThrow(projectGuestMapSource(story)),
  );
  expect(source.paragraphs.every((row) => !row.landmark)).toBe(true);
  expect(
    source.paragraphs.every((row) => row.assistantTranscripts.length === 0),
  ).toBe(true);
  expect(JSON.stringify(source)).not.toContain("PRIVATE");
});

it("excludes remarks, drafts and private metadata even when present on a guest story", () => {
  const accountWire = Schema.encodeSync(Story)(account);
  const story = guestWith({
    marks: [],
    ink: [],
    notes: {},
    keptAnswers: {},
    threads: [],
    remarks: accountWire.remarks,
    pencil: { "0": "PRIVATE pencil" },
    reflection: "PRIVATE reflection",
    response: "PRIVATE response",
    title: "PRIVATE title",
    summary: "PRIVATE summary",
    url: "https://example.invalid/PRIVATE",
  });
  const source = Redacted.value(
    Result.getOrThrow(projectGuestMapSource(story)),
  );
  expect(source.paragraphs.every((row) => !row.landmark)).toBe(true);
  const serialized = JSON.stringify(source);
  for (const excluded of [
    "PRIVATE",
    "Note text.",
    "Notebook/Counting.md",
    "A gauge is a promise.",
    "Unfinished guest note",
    "Margin sketch",
    "pdfDigest",
    "dictionaryLookups",
    "drafts",
    "remarks",
  ])
    expect(serialized).not.toContain(excluded);
});

it("keeps successful projection text redacted in JSON and diagnostic inspection", () => {
  const result = projectGuestMapSource(guest);
  expect(Result.isSuccess(result)).toBe(true);
  for (const serialized of [
    JSON.stringify(result),
    inspect(result, { depth: null }),
  ]) {
    for (const text of ["Boil", "on-device answer", "infusion", guest.id]) {
      expect(serialized).not.toContain(text);
    }
  }
});

it.each([{ paragraphs: [] }, { paragraphs: ["", " \t\n ", "😀"] }])(
  "preserves an empty or blank guest map without inventing rows",
  ({ paragraphs }) => {
    const story = guestWith({
      paragraphs,
      marks: [],
      ink: [],
      notes: {},
      keptAnswers: {},
      threads: [],
    });
    const source = Redacted.value(
      Result.getOrThrow(projectGuestMapSource(story)),
    );
    expect(source.paragraphs.map((row) => row.body)).toEqual(paragraphs);
    expect(source.paragraphs.map((row) => row.index)).toEqual(
      paragraphs.map((_, index) => index),
    );
  },
);
