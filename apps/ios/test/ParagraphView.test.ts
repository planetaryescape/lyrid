import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Result, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  buildParagraphProps,
  decodeLinkActivatedEvent,
  decodeOpenMarginEvent,
  decodeSelectionChangedEvent,
  isValidUtf16Range,
  PARAGRAPH_EVENT_VERSION,
  ParagraphView,
  type ParagraphEventContext,
} from "../src/reader/ParagraphView";
import { decodeLibrarySnapshot } from "../src/story/StoryCodec";
import { LineLook, PassageInk } from "../src/story/StoryParts";
import { StoryId } from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_BYTES = new Uint8Array(
  readFileSync(
    resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
  ),
);

const loadRichFixtureStory = Effect.gen(function* () {
  const stories = yield* decodeLibrarySnapshot({
    _tag: "legacyJson",
    userVersion: 0,
    payload: SWIFT_FIXTURE_BYTES,
  });
  return stories[1];
});

it.effect(
  "encodes Story paragraphs, UTF-16 astral spans, multi-paragraph ink, and all block kinds from the Swift fixture",
  () =>
    Effect.gen(function* () {
      const rich = yield* loadRichFixtureStory;
      expect(rich).toBeDefined();
      if (rich === undefined) return;
      const marks = rich.ink === undefined ? [] : Array.from(rich.ink.values());

      const p0 = buildParagraphProps({
        storyId: rich.id,
        textVersion: 3,
        paragraphIndex: 0,
        text: rich.paragraphs[0] ?? "",
        look: rich.looks?.["0"],
        marks,
        wash: rich.marks.has(0),
      });
      expect(p0.block).toEqual({ kind: "heading", level: 2 });
      expect(p0.wash).toBe(true);
      expect(p0.spans).toEqual([
        {
          start: 9,
          length: 14,
          bold: true,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
        },
        {
          start: 28,
          length: 4,
          bold: false,
          italic: true,
          code: true,
          struck: true,
          raised: true,
          lowered: true,
          link: "https://example.com/wait",
        },
      ]);
      expect(p0.text.slice(9, 9 + 14)).toBe("clear 👋 water");
      expect(p0.marks).toEqual([
        { start: 9, length: 14, kind: "highlight", color: "green" },
      ]);

      const p1 = buildParagraphProps({
        storyId: rich.id,
        textVersion: 3,
        paragraphIndex: 1,
        text: rich.paragraphs[1] ?? "",
        look: rich.looks?.["1"],
        marks,
        wash: rich.marks.has(1),
      });
      expect(p1.block).toEqual({ kind: "item", marker: "3.", depth: 1 });
      expect(p1.marks).toEqual([
        { start: 0, length: 6, kind: "highlight", color: "green" },
        { start: 11, length: 3, kind: "underline", color: "graphite" },
      ]);
      expect(p1.text.slice(0, 6)).toBe("𝄞 Tea");
      expect(p1.text.slice(11, 14)).toBe("tea");

      expect(
        buildParagraphProps({
          storyId: rich.id,
          textVersion: 3,
          paragraphIndex: 2,
          text: rich.paragraphs[2] ?? "",
          look: rich.looks?.["2"],
          marks,
        }),
      ).toMatchObject({
        block: { kind: "quote" },
        marks: [{ start: 5, length: 3, kind: "highlight", color: "yellow" }],
      });
      expect(
        buildParagraphProps({
          storyId: rich.id,
          textVersion: 3,
          paragraphIndex: 3,
          text: rich.paragraphs[3] ?? "",
          look: rich.looks?.["3"],
        }).block,
      ).toEqual({ kind: "body" });
      expect(
        buildParagraphProps({
          storyId: rich.id,
          textVersion: 3,
          paragraphIndex: 4,
          text: rich.paragraphs[4] ?? "",
          look: rich.looks?.["4"],
        }).block,
      ).toEqual({ kind: "code" });
      expect(
        buildParagraphProps({
          storyId: rich.id,
          textVersion: 3,
          paragraphIndex: 5,
          text: rich.paragraphs[5] ?? "",
          look: rich.looks?.["5"],
        }).block,
      ).toEqual({ kind: "caption" });
      expect(
        buildParagraphProps({
          storyId: rich.id,
          textVersion: 3,
          paragraphIndex: 6,
          text: rich.paragraphs[6] ?? "",
          look: rich.looks?.["6"],
        }).block,
      ).toEqual({ kind: "cell", row: 0, column: 0, header: true });
    }),
);

it("drops malformed UTF-16 ranges, split surrogate pairs, and disallowed link schemes when building props", () => {
  const storyId = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
  const text = "Boil the clear 👋 water and wait.";
  const look = Schema.decodeSync(LineLook)({
    block: { body: {} },
    spans: [
      {
        start: 15,
        length: 1,
        style: {
          bold: true,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
        },
      },
      {
        start: 16,
        length: 2,
        style: {
          bold: true,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
        },
      },
      {
        start: 30,
        length: 10,
        style: {
          bold: true,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
        },
      },
      {
        start: 28,
        length: 4,
        style: {
          bold: false,
          italic: true,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
          link: "javascript:alert(1)",
        },
      },
      {
        start: 5,
        length: 3,
        style: {
          bold: false,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
          link: "http:example.com",
        },
      },
      {
        start: 0,
        length: 4,
        style: {
          bold: false,
          italic: false,
          code: false,
          struck: false,
          raised: false,
          lowered: false,
          link: "mailto:reader@example.com",
        },
      },
    ],
    before: [],
    after: [],
  });
  const shiftedMark = Schema.decodeSync(PassageInk)({
    id: "11111111-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "water",
    offset: 99,
    kind: "highlight",
    color: "yellow",
    imported: false,
  });
  const badKindMark = Schema.decodeSync(PassageInk)({
    id: "22222222-2222-4222-8222-222222222222",
    paragraph: 0,
    text: "clear",
    offset: 9,
    kind: "scribble",
    color: "yellow",
    imported: false,
  });

  const props = buildParagraphProps({
    storyId,
    textVersion: -3,
    paragraphIndex: 0,
    text,
    look,
    marks: [shiftedMark, badKindMark],
  });

  expect(props.textVersion).toBe(0);
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1.5,
      paragraphIndex: -2,
      text,
    }),
  ).toMatchObject({ textVersion: 0, paragraphIndex: 0 });
  expect(props.spans).toEqual([
    {
      start: 28,
      length: 4,
      bold: false,
      italic: true,
      code: false,
      struck: false,
      raised: false,
      lowered: false,
    },
    {
      start: 5,
      length: 3,
      bold: false,
      italic: false,
      code: false,
      struck: false,
      raised: false,
      lowered: false,
    },
    {
      start: 0,
      length: 4,
      bold: false,
      italic: false,
      code: false,
      struck: false,
      raised: false,
      lowered: false,
      link: "mailto:reader@example.com",
    },
  ]);
  expect(props.marks).toEqual([
    { start: 18, length: 5, kind: "highlight", color: "yellow" },
  ]);
});

it("resolves marks across NFC/NFD/Hangul normalization, rejects mid-cluster marks, and sorts ties by uppercase code-unit order", () => {
  const storyId = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
  const nfdParagraph = "caf\u0065\u0301 日本 isn\u2019t";
  // Uppercase order (Swift UUID.uuidString): "AAAAAAAA-..." < "BBBBBBBB-..." < "C1111111-..."
  // Raw ASCII without uppercasing would sort "BBBBBBBB-..." before "aaaaaaaa-...".
  const lowerA = Schema.decodeSync(PassageInk)({
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "caf\u00e9",
    offset: 0,
    kind: "highlight",
    color: "pink",
    imported: false,
  });
  const upperB = Schema.decodeSync(PassageInk)({
    id: "BBBBBBBB-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "caf\u00e9",
    offset: 0,
    kind: "highlight",
    color: "blue",
    imported: false,
  });
  const lowerC = Schema.decodeSync(PassageInk)({
    id: "c1111111-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "caf\u00e9",
    offset: 0,
    kind: "highlight",
    color: "green",
    imported: true,
  });
  const unaccentedMark = Schema.decodeSync(PassageInk)({
    id: "d1111111-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "cafe",
    offset: 0,
    kind: "highlight",
    color: "yellow",
    imported: false,
  });
  const midCombiningAtOffset = Schema.decodeSync(PassageInk)({
    id: "e1111111-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "\u0301",
    offset: 4,
    kind: "underline",
    color: "cobalt",
    imported: false,
  });
  const midCombiningFallback = Schema.decodeSync(PassageInk)({
    id: "e2222222-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "\u0301",
    offset: 0,
    kind: "underline",
    color: "cobalt",
    imported: false,
  });

  const nfdProps = buildParagraphProps({
    storyId,
    textVersion: 1,
    paragraphIndex: 0,
    text: nfdParagraph,
    marks: [
      lowerC,
      upperB,
      unaccentedMark,
      midCombiningAtOffset,
      midCombiningFallback,
      lowerA,
    ],
  });
  expect(nfdProps.marks).toEqual([
    { start: 0, length: 5, kind: "highlight", color: "pink" },
    { start: 0, length: 5, kind: "highlight", color: "blue" },
    { start: 0, length: 5, kind: "highlight", color: "green" },
  ]);
  expect(nfdParagraph.slice(0, 5)).toBe("caf\u0065\u0301");

  const nfcParagraph = "Warm caf\u00e9 morning";
  const nfdMark = Schema.decodeSync(PassageInk)({
    id: "f1111111-1111-4111-8111-111111111111",
    paragraph: 0,
    text: "caf\u0065\u0301",
    offset: 0,
    kind: "underline",
    color: "cobalt",
    imported: true,
  });
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: nfcParagraph,
      marks: [nfdMark],
    }).marks,
  ).toEqual([{ start: 5, length: 4, kind: "underline", color: "cobalt" }]);

  // Hangul Jamo L+V, L+V+T, and LV+T canonical composition + mid-syllable rejection.
  const hangulLv = "\u1100\u1161";
  const hangulLvt = "hi \u1100\u1161\u11A8!";
  const hangulLvPlusT = "hi \uAC00\u11A8!";
  const hangulPrecomposed = "hi \uAC01!";
  const makeHangulMark = (id: string, text: string, offset = 0) =>
    Schema.decodeSync(PassageInk)({
      id,
      paragraph: 0,
      text,
      offset,
      kind: "highlight",
      color: "green",
      imported: true,
    });

  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: hangulLv,
      marks: [
        makeHangulMark("11111111-1111-4111-8111-111111111111", "\uAC00"),
        makeHangulMark("22222222-1111-4111-8111-111111111111", "\u1100", 0),
        makeHangulMark("33333333-1111-4111-8111-111111111111", "\u1161", 1),
      ],
    }).marks,
  ).toEqual([{ start: 0, length: 2, kind: "highlight", color: "green" }]);
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: hangulLvt,
      marks: [makeHangulMark("11111111-1111-4111-8111-111111111111", "\uAC01")],
    }).marks,
  ).toEqual([{ start: 3, length: 3, kind: "highlight", color: "green" }]);
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: hangulLvPlusT,
      marks: [makeHangulMark("11111111-1111-4111-8111-111111111111", "\uAC01")],
    }).marks,
  ).toEqual([{ start: 3, length: 2, kind: "highlight", color: "green" }]);
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: hangulPrecomposed,
      marks: [
        makeHangulMark(
          "11111111-1111-4111-8111-111111111111",
          "\u1100\u1161\u11A8",
        ),
      ],
    }).marks,
  ).toEqual([{ start: 3, length: 1, kind: "highlight", color: "green" }]);

  // Long combining-mark run resolves following text and rejects mid-run combining offsets.
  const longCombiningRun = `e${"\u0301".repeat(2_000)} tea`;
  expect(
    buildParagraphProps({
      storyId,
      textVersion: 1,
      paragraphIndex: 0,
      text: longCombiningRun,
      marks: [
        makeHangulMark("11111111-1111-4111-8111-111111111111", "tea", 0),
        makeHangulMark("22222222-1111-4111-8111-111111111111", "\u0301", 500),
      ],
    }).marks,
  ).toEqual([{ start: 2_002, length: 3, kind: "highlight", color: "green" }]);
});

it("validates event versions, story/text identity, UTF-16 bounds, surrogate boundaries, and link schemes", () => {
  const storyId = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
  const otherStoryId = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
  const context: ParagraphEventContext = {
    storyId,
    textVersion: 2,
    paragraphIndex: 0,
    text: "Boil the clear 👋 water and wait.",
  };

  expect(
    Result.isSuccess(
      decodeOpenMarginEvent(
        {
          version: PARAGRAPH_EVENT_VERSION,
          storyId,
          textVersion: 2,
          paragraphIndex: 0,
        },
        context,
      ),
    ),
  ).toBe(true);
  for (const [payload, expectedReason] of [
    [{ version: 2, storyId, textVersion: 2, paragraphIndex: 0 }, "malformed"],
    [
      { version: 1, storyId, textVersion: 1, paragraphIndex: 0 },
      "stale_context",
    ],
    [
      { version: 1, storyId: otherStoryId, textVersion: 2, paragraphIndex: 0 },
      "stale_context",
    ],
    [
      { version: 1, storyId, textVersion: 2, paragraphIndex: 0, extra: true },
      "malformed",
    ],
  ] as const) {
    const failed = decodeOpenMarginEvent(payload, context);
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.reason).toBe(expectedReason);
    }
  }

  const validSelection = decodeSelectionChangedEvent(
    {
      version: 1,
      storyId,
      textVersion: 2,
      paragraphIndex: 0,
      start: 9,
      length: 14,
    },
    context,
  );
  expect(Result.isSuccess(validSelection)).toBe(true);
  expect(
    Result.isSuccess(
      decodeSelectionChangedEvent(
        {
          version: 1,
          storyId,
          textVersion: 2,
          paragraphIndex: 0,
          start: 0,
          length: 0,
        },
        context,
      ),
    ),
  ).toBe(true);

  for (const [badRange, expectedReason] of [
    [{ start: -1, length: 2 }, "malformed"],
    [{ start: 15, length: 1 }, "invalid_range"],
    [{ start: 16, length: 1 }, "invalid_range"],
    [{ start: 16, length: 7 }, "invalid_range"],
    [{ start: 14, length: 2 }, "invalid_range"],
    [{ start: 30, length: 4 }, "invalid_range"],
    [{ start: 9.5, length: 2 }, "malformed"],
  ] as const) {
    const failed = decodeSelectionChangedEvent(
      {
        version: 1,
        storyId,
        textVersion: 2,
        paragraphIndex: 0,
        ...badRange,
      },
      context,
    );
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.reason).toBe(expectedReason);
    }
  }

  for (const goodUrl of [
    "https://example.com/wait",
    "http://localhost:3107/article",
    "mailto:reader@example.com",
  ]) {
    expect(
      Result.isSuccess(
        decodeLinkActivatedEvent(
          {
            version: 1,
            storyId,
            textVersion: 2,
            paragraphIndex: 0,
            url: goodUrl,
          },
          context,
        ),
      ),
    ).toBe(true);
  }

  for (const badUrl of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,hi",
    "http:example.com",
    "https:example.com/wait",
    "https://example.com/\n",
    "https://",
    " https://example.com/wait",
  ]) {
    const failed = decodeLinkActivatedEvent(
      {
        version: 1,
        storyId,
        textVersion: 2,
        paragraphIndex: 0,
        url: badUrl,
      },
      context,
    );
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.reason).toBe("malformed");
    }
  }
});

const hasLoneSurrogate = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

const AstralProbeText = Schema.Array(
  Schema.Literals(["a", " ", "👋", "𝄞", "e\u0301", "日"]),
);
const ProbeBound = Schema.Int.check(
  Schema.isBetween({ minimum: -2, maximum: 24 }),
);

it.effect.prop(
  "accepted UTF-16 ranges on well-formed Unicode strings never slice into lone surrogates",
  [AstralProbeText, ProbeBound, ProbeBound],
  ([pieces, start, length]) =>
    Effect.sync(() => {
      const text = pieces.join("");
      if (!isValidUtf16Range(text, start, length)) return;
      const sliced = text.slice(start, start + length);
      expect(hasLoneSurrogate(sliced)).toBe(false);
    }),
);

const HarnessMessage = UiSchema.TaggedEnum({
  MarginOpened: { paragraphIndex: Schema.Int },
  Selected: { start: Schema.Int, length: Schema.Int },
  LinkOpened: { url: Schema.String },
});

const ParagraphHarness = Native.component({
  name: "ParagraphHarness",
  props: Schema.Struct({
    storyId: StoryId,
    textVersion: Schema.Int,
    paragraphIndex: Schema.Int,
    text: Schema.String,
  }),
  model: Schema.Struct({
    storyId: StoryId,
    textVersion: Schema.Int,
    paragraphIndex: Schema.Int,
    text: Schema.String,
    marginOpens: Schema.Int,
    selection: Schema.String,
    lastLink: Schema.String,
  }),
  message: HarnessMessage,
}).make({
  init: ($) => ({
    storyId: $.props.storyId,
    textVersion: $.props.textVersion,
    paragraphIndex: $.props.paragraphIndex,
    text: $.props.text,
    marginOpens: 0,
    selection: "none",
    lastLink: "none",
  }),
  update: {
    MarginOpened: ($) => $.evolve({ marginOpens: (count) => count + 1 }),
    Selected: ($, { start, length }) =>
      $.evolve({ selection: `${start}:${length}` }),
    LinkOpened: ($, { url }) => $.evolve({ lastLink: url }),
  },
  view: (h, model) =>
    h.view.children(
      ParagraphView(h, {
        props: {
          storyId: model.storyId,
          textVersion: model.textVersion,
          paragraphIndex: model.paragraphIndex,
          text: model.text,
        },
        onOpenMargin: ({ paragraphIndex }) =>
          HarnessMessage.MarginOpened({ paragraphIndex }),
        onSelectionChanged: ({ start, length }) =>
          HarnessMessage.Selected({ start, length }),
        onLinkActivated: ({ url }) => HarnessMessage.LinkOpened({ url }),
      }).prop("testID", "paragraph-0"),
      h.text.prop("testID", "margin-count").children(`${model.marginOpens}`),
      h.text.prop("testID", "selection-range").children(model.selection),
      h.text.prop("testID", "last-link").children(model.lastLink),
    ),
});

it.effect(
  "delivers valid decoded events through ParagraphView and drops stale or invalid native payloads before UI reacts",
  () =>
    Effect.gen(function* () {
      const storyId = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
      const text = "Boil the clear 👋 water and wait.";
      const play = yield* Play.make(ParagraphHarness, {
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
        text,
      });

      const target = Locator.testId("paragraph-0");

      yield* play.fire(target, "openMargin", {
        version: 1,
        storyId,
        textVersion: 3,
        paragraphIndex: 0,
      });
      yield* play.expectIgnored();
      yield* play.fire(target, "selectionChanged", {
        version: 1,
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
        start: 15,
        length: 1,
      });
      yield* play.expectIgnored();
      yield* play.fire(target, "linkActivated", {
        version: 1,
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
        url: "javascript:alert(1)",
      });
      yield* play.expectIgnored();

      yield* play.expect(Locator.testId("margin-count")).toHaveText("0");
      yield* play.expect(Locator.testId("selection-range")).toHaveText("none");
      yield* play.expect(Locator.testId("last-link")).toHaveText("none");

      yield* play.fire(target, "openMargin", {
        version: 1,
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
      });
      yield* play.fire(target, "selectionChanged", {
        version: 1,
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
        start: 9,
        length: 14,
      });
      yield* play.fire(target, "linkActivated", {
        version: 1,
        storyId,
        textVersion: 4,
        paragraphIndex: 0,
        url: "https://example.com/wait",
      });

      yield* play.expect(Locator.testId("margin-count")).toHaveText("1");
      yield* play.expect(Locator.testId("selection-range")).toHaveText("9:14");
      yield* play
        .expect(Locator.testId("last-link"))
        .toHaveText("https://example.com/wait");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(TestHost.layer(), TestDevice.layer("ios"))),
    ),
);
