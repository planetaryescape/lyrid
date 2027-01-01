import { describe, expect, it } from "@effect/vitest";
import {
  type GuestStoryDocument,
  StoryGeneration,
} from "../src/library/LibraryModels";
import { groupParagraphRows } from "../src/reader/GuestReaderCommand";
import { matchReaderParagraphs, readerRowIndex } from "../src/reader/ReaderMap";
import { StoryId, SwiftUuid } from "../src/story/SwiftPrimitives";

function document(
  fields: Partial<GuestStoryDocument> = {},
): GuestStoryDocument {
  return {
    id: StoryId.make("A1111111-1111-4111-8111-111111111111"),
    rank: 0,
    generation: StoryGeneration.make(0),
    title: "A synthetic article",
    paragraphs: ["Tea tea", "Another thought", "Blue", "A quiet passage"],
    notes: { "1": "A note about tea", "2": "sky" },
    marks: new Set(),
    position: 0,
    audioPosition: 0,
    finished: false,
    favorite: false,
    summary: "",
    ...fields,
  };
}

describe("guest article map", () => {
  it("returns ordered unique paragraph indices for body and own-note matches", () => {
    const input = document();
    expect(matchReaderParagraphs(input, " tea ")).toEqual([0, 1]);
    expect(matchReaderParagraphs(input, "sky")).toEqual([2]);
    expect(matchReaderParagraphs(input, "blue sky")).toEqual([]);
    expect(matchReaderParagraphs(input, "thought Blue")).toEqual([]);
    expect(matchReaderParagraphs(input, "missing")).toEqual([]);
  });

  it("shows every paragraph for an empty query and never searches library metadata", () => {
    const input = document({
      title: "Only the title",
      author: "Only the author",
      summary: "Only the summary",
    });
    expect(matchReaderParagraphs(input, " \n\t")).toEqual([0, 1, 2, 3]);
    expect(matchReaderParagraphs(input, "Only")).toEqual([]);
    expect(matchReaderParagraphs(document({ paragraphs: [] }), "")).toEqual([]);
  });

  it("filters by note, paragraph-mark and multi-paragraph ink landmarks without changing them", () => {
    const first = SwiftUuid.make("11111111-1111-4111-8111-111111111111");
    const second = SwiftUuid.make("22222222-2222-4222-8222-222222222222");
    const input = document({
      paragraphs: ["Tea", "Tea", "Tea", "Tea", "Tea", "Tea"],
      notes: { "1": "Saved writing" },
      marks: new Set([0]),
      ink: new Map([
        [
          first,
          {
            id: first,
            paragraph: 2,
            text: "Tea",
            offset: 0,
            kind: "underline",
            color: "graphite",
            imported: false,
          },
        ],
        [
          second,
          {
            id: second,
            paragraph: 3,
            text: "Tea Tea",
            offset: 0,
            kind: "highlight",
            color: "yellow",
            imported: false,
            pieces: [
              { paragraph: 3, offset: 0, length: 3 },
              { paragraph: 4, offset: 0, length: 3 },
            ],
          },
        ],
      ]),
    });
    const before = structuredClone(input);
    expect(matchReaderParagraphs(input, "tea", true)).toEqual([0, 1, 2, 3, 4]);
    expect(matchReaderParagraphs(input, "", true)).toEqual([0, 1, 2, 3, 4]);
    expect(matchReaderParagraphs(input, "saved", true)).toEqual([1]);
    expect(matchReaderParagraphs(input, "tea")).toEqual([0, 1, 2, 3, 4, 5]);
    expect(input).toEqual(before);
  });

  it.each([
    ["Café", "cafe", true],
    ["Cafe\u0301", "CAFÉ", true],
    ["Tea 𝄞 tea tea", "𝄞 tea", true],
    ["A 👩🏽‍🚀 reads", "👩🏽‍🚀", true],
    ["ПРИВЕТ", "привет", true],
    ["İstanbul", "istanbul", true],
    ["Istanbul", "ıstanbul", false],
    ["각", "\u1100\u1161\u11A8", true],
    ["Ｔｅａ", "tea", false],
    ["blue  sky", "blue sky", false],
    ["blue\nsky", "blue sky", false],
    ["Ångström", "angstrom", true],
  ])(
    "matches the local Foundation example %j containing %j",
    (text, query, matches) => {
      expect(
        matchReaderParagraphs(
          document({ paragraphs: [text], notes: {} }),
          query,
        ),
      ).toEqual(matches ? [0] : []);
    },
  );

  it.each([
    ["κόσμος", "κοσμοσ"],
    ["Straße", "STRASSE"],
    ["ﬀ", "ff"],
    ["①", "1"],
  ])(
    "records a known mismatch with Foundation en_ZA, which matches %j containing %j",
    (text, query) => {
      expect(
        matchReaderParagraphs(
          document({ paragraphs: [text], notes: {} }),
          query,
        ),
      ).toEqual([]);
    },
  );

  it("maps table cells to the grouped virtual-list row rather than a paragraph offset", () => {
    const rows = groupParagraphRows(
      {
        "1": {
          block: { _tag: "cell", row: 0, column: 0, header: true },
          spans: [],
          before: [],
          after: [],
        },
        "2": {
          block: { _tag: "cell", row: 0, column: 1, header: true },
          spans: [],
          before: [],
          after: [],
        },
      },
      4,
    );
    expect(rows).toEqual([[0], [1, 2], [3]]);
    expect(readerRowIndex(rows, 0)).toBe(0);
    expect(readerRowIndex(rows, 1)).toBe(1);
    expect(readerRowIndex(rows, 2)).toBe(1);
    expect(readerRowIndex(rows, 3)).toBe(2);
    expect(readerRowIndex(rows, 4)).toBeUndefined();
    expect(readerRowIndex([], 0)).toBeUndefined();
  });
});
