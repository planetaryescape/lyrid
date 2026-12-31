import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  decodeLibrarySnapshot,
  decodeStoredStoryRow,
  decodeStory,
  encodeLegacyLibrary,
  encodeStoredStoryRow,
  encodeStoryBlob,
  encodeStoryJson,
  Story,
} from "../src/story/StoryCodec";
import { PageSource, StoryFeed } from "../src/story/StoryParts";
import { SwiftUuid } from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const ACCOUNT_FIXTURE_PATH = resolve(
  process.cwd(),
  "Tests/Fixtures/account.json",
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(SWIFT_FIXTURE_PATH));
const FIXTURE_ENTRIES = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(new TextDecoder().decode(FIXTURE_BYTES)));
const SafeAccountSlice = Schema.Struct({
  "mutation readingPages:prepareSource": PageSource,
  "query annotations:listByArticle": Schema.Array(
    Schema.Struct({
      _id: Schema.String,
      type: Schema.String,
      anchorText: Schema.String,
      content: Schema.String,
    }),
  ),
  "query feeds:list": Schema.Array(StoryFeed),
});

it.effect(
  "losslessly round-trips minimal, rich UTF-16 guest, and full account-hidden Swift story fixtures",
  () =>
    Effect.gen(function* () {
      const [minimalWire, richWire, accountWire] = FIXTURE_ENTRIES;
      expect(minimalWire).toBeDefined();
      expect(richWire).toBeDefined();
      expect(accountWire).toBeDefined();

      const minimalJson = yield* encodeStoryJson(
        yield* decodeStory(JSON.stringify(minimalWire)),
      );
      expect(minimalJson).not.toContain("keptAnswers");
      expect(minimalJson).not.toContain("accountID");
      expect(JSON.parse(minimalJson)).toEqual(minimalWire);

      const rich = yield* decodeStory(
        new TextEncoder().encode(JSON.stringify(richWire)),
      );
      expect(rich.accountID).toBeUndefined();
      const firstLine = rich.paragraphs[0] ?? "";
      const firstLook = rich.looks?.["0"];
      expect(firstLook?.block).toEqual({ _tag: "heading", level: 2 });
      const emojiSpan = firstLook?.spans[0];
      const tailSpan = firstLook?.spans[1];
      expect(
        emojiSpan
          ? firstLine.slice(emojiSpan.start, emojiSpan.start + emojiSpan.length)
          : undefined,
      ).toBe("clear 👋 water");
      expect(
        tailSpan
          ? firstLine.slice(tailSpan.start, tailSpan.start + tailSpan.length)
          : undefined,
      ).toBe("wait");

      const astralMark = rich.ink?.get(
        SwiftUuid.make("11111111-1111-4111-8111-111111111111"),
      );
      expect(astralMark?.offset).toBe(11);
      expect(
        astralMark
          ? (rich.paragraphs[1] ?? "").slice(
              astralMark.offset,
              astralMark.offset + astralMark.text.length,
            )
          : undefined,
      ).toBe("tea");

      expect(rich.dictionaryLookups?.[0]?.date).toBe(799123456.123456);
      const richBlob = yield* encodeStoryBlob(rich);
      expect(JSON.parse(new TextDecoder().decode(richBlob))).toEqual(richWire);

      const account = yield* decodeStory(JSON.stringify(accountWire));
      expect(account.accountID).toBe("synthetic_reader");
      expect(account.pageSource?.nativeIndices).toEqual([-1, 1]);
      expect(account.sync?.started).toBe(799125000.0);
      expect(JSON.parse(yield* encodeStoryJson(account))).toEqual(accountWire);
    }),
);

it.effect(
  "decodes Swift escaped-slash JSON, relative string URLs, Foundation UUIDs, null decodeIfPresent fields, -0.0 dates, and account fixture fragments",
  () =>
    Effect.gen(function* () {
      const swiftEscaped =
        '{"id":"11111111-1111-1111-1111-111111111111","title":"Escaped","url":"https:\\/\\/example.com\\/a\\/b","paragraphs":["One"],"author":null,"keptAnswers":null,"position":0,"audioPosition":0,"finished":false,"favorite":false,"marks":[],"ink":["DEADBEEF-DEAD-BEEF-DEAD-BEEFDEADBEEF",{"id":"DEADBEEF-DEAD-BEEF-DEAD-BEEFDEADBEEF","paragraph":0,"text":"One","offset":0,"kind":"highlight","color":"yellow","imported":false}],"notes":{"0":"<p>Keep<\\/p>"},"summary":"","stamp":{"synced":-0.0,"automatic":false}}';
      const decoded = yield* decodeStory(swiftEscaped);
      expect(decoded.id).toBe("11111111-1111-1111-1111-111111111111");
      expect(decoded.url).toBe("https://example.com/a/b");
      expect(
        decoded.ink?.has(
          SwiftUuid.make("DEADBEEF-DEAD-BEEF-DEAD-BEEFDEADBEEF"),
        ),
      ).toBe(true);
      expect(decoded.notes["0"]).toBe("<p>Keep</p>");
      expect("author" in decoded).toBe(false);
      expect("keptAnswers" in decoded).toBe(false);
      expect(Object.is(decoded.stamp?.synced, 0)).toBe(true);
      expect(yield* encodeStoryJson(decoded)).not.toContain("null");

      for (const url of [
        "essays/ferry",
        "/archive/essays/ferry",
        "#top",
        "file:///tmp/doc.pdf",
      ]) {
        const relativeStory = { ...FIXTURE_ENTRIES[0], url };
        const roundTripped = yield* encodeStoryJson(
          yield* decodeStory(JSON.stringify(relativeStory)),
        );
        expect(JSON.parse(roundTripped)).toEqual(relativeStory);
      }

      const accountFixture = yield* Schema.decodeUnknownEffect(
        SafeAccountSlice,
      )(JSON.parse(readFileSync(ACCOUNT_FIXTURE_PATH, "utf8")));
      const firstFeed = accountFixture["query feeds:list"][0];
      const firstRemark = accountFixture["query annotations:listByArticle"][0];
      const combined = {
        ...FIXTURE_ENTRIES[0],
        pageSource: accountFixture["mutation readingPages:prepareSource"],
        feed: firstFeed,
        remarks: firstRemark
          ? [
              {
                id: firstRemark._id,
                type: firstRemark.type,
                anchorText: firstRemark.anchorText,
                content: firstRemark.content,
                paragraph: 0,
              },
            ]
          : [],
      };
      const parsed = yield* decodeStory(JSON.stringify(combined));
      expect(JSON.parse(yield* encodeStoryJson(parsed))).toEqual(combined);
    }),
);

it.effect(
  "rejects corrupt bytes, malformed JSON, excess keys, bad Swift maps, and bad offsets without leaking private text",
  () =>
    Effect.gen(function* () {
      const base = FIXTURE_ENTRIES[0];
      const secret = "private-margin-sentinel-7391";
      const inkId = "11111111-1111-4111-8111-111111111111";
      const inkItem = {
        id: inkId,
        paragraph: 0,
        text: "a",
        offset: 0,
        kind: "highlight",
        color: "yellow",
        imported: false,
      };

      const cases: ReadonlyArray<Uint8Array | string> = [
        new Uint8Array([0xff, 0xfe, 0x07, 0x07]),
        "not json",
        JSON.stringify({ id: base?.id, title: secret, paragraphs: [secret] }),
        JSON.stringify({ ...base, title: secret, [secret]: { "0": secret } }),
        JSON.stringify({ ...base, id: "11111111-1111-1111-1111-11111111111g" }),
        JSON.stringify({ ...base, notes: { [secret]: "bad-note-key" } }),
        JSON.stringify({
          ...base,
          drafts: {
            [secret]: {
              words: "a",
              quote: "b",
              attempt: { id: inkId, seen: [], sent: [] },
              date: 0,
              [secret]: 1,
            },
          },
        }),
        JSON.stringify({
          ...base,
          looks: {
            "0": { block: { footnote: {} }, spans: [], before: [], after: [] },
          },
        }),
        JSON.stringify({ ...base, ink: { [inkId]: inkItem } }),
        JSON.stringify({ ...base, ink: [inkId] }),
        JSON.stringify({
          ...base,
          ink: [inkId, inkItem, inkId.toLowerCase(), inkItem],
        }),
        JSON.stringify({ ...base, notes: { "01": "bad key" } }),
        JSON.stringify({
          ...base,
          ink: [inkId, { ...inkItem, offset: -1 }],
        }),
        JSON.stringify({ ...base, url: "" }),
        JSON.stringify({ ...base, url: "http://[::1" }),
        JSON.stringify({ ...base, url: "https://example.com/\n" }),
        JSON.stringify({
          ...base,
          url: {
            relative: "essays/ferry",
            base: "https://example.com/archive/",
          },
        }),
      ];

      for (const bad of cases) {
        const failure = yield* Effect.flip(decodeStory(bad));
        expect(failure._tag).toBe("StoryCodecError");
        expect(failure.message).not.toContain(secret);
      }
    }),
);

it.effect(
  "decodes legacy Library.json revision 0 and SQLite revision 1 rows in rank DESC order",
  () =>
    Effect.gen(function* () {
      const stories = yield* decodeLibrarySnapshot({
        _tag: "legacyJson",
        userVersion: 0,
        payload: FIXTURE_BYTES,
      });
      expect(stories).toHaveLength(3);
      expect(JSON.parse(yield* encodeLegacyLibrary(stories))).toEqual(
        FIXTURE_ENTRIES,
      );

      const rows = yield* Effect.forEach(stories, (story, index) =>
        encodeStoredStoryRow(story, stories.length - index),
      );
      const fromSqlite = yield* decodeLibrarySnapshot({
        _tag: "sqlite",
        userVersion: 1,
        rows: [...rows].reverse(),
      });
      expect(fromSqlite).toEqual(stories);

      const emptyZero = yield* decodeLibrarySnapshot({
        _tag: "sqlite",
        userVersion: 0,
        rows: [],
      });
      expect(emptyZero).toEqual([]);

      const lowercaseId = "0a1b2c3d-4e5f-4678-9abc-def012345678";
      const lowercaseWire = { ...FIXTURE_ENTRIES[0], id: lowercaseId };
      const lowercaseStory = yield* decodeStory(JSON.stringify(lowercaseWire));
      const encodedRow = yield* encodeStoredStoryRow(lowercaseStory, 1);
      expect(encodedRow.id).toBe(lowercaseId.toUpperCase());
      expect(JSON.parse(new TextDecoder().decode(encodedRow.body))).toEqual(
        lowercaseWire,
      );
      expect(yield* decodeStoredStoryRow(encodedRow)).toEqual({
        rank: 1,
        story: lowercaseStory,
      });
    }),
);

it.effect(
  "rejects unsupported library revisions, row id mismatches, and duplicate SQLite rows",
  () =>
    Effect.gen(function* () {
      const first = yield* decodeStory(JSON.stringify(FIXTURE_ENTRIES[0]));
      const row = yield* encodeStoredStoryRow(first, 1);

      for (const snapshot of [
        { _tag: "sqlite" as const, userVersion: 2, rows: [row] },
        { _tag: "sqlite" as const, userVersion: -1, rows: [] },
        { _tag: "legacyJson" as const, userVersion: 1, payload: "[]" },
      ]) {
        const failure = yield* Effect.flip(decodeLibrarySnapshot(snapshot));
        expect(failure._tag).toBe("UnsupportedLibraryRevision");
      }

      const zeroWithRows = yield* Effect.flip(
        decodeLibrarySnapshot({ _tag: "sqlite", userVersion: 0, rows: [row] }),
      );
      expect(zeroWithRows._tag).toBe("StoryCodecError");

      const duplicate = yield* Effect.flip(
        decodeLibrarySnapshot({
          _tag: "sqlite",
          userVersion: 1,
          rows: [row, row],
        }),
      );
      expect(duplicate._tag).toBe("StoryCodecError");

      const mismatchedDecode = yield* Effect.flip(
        decodeStoredStoryRow({
          id: "00000000-0000-4000-8000-000000000000",
          rank: 1,
          body: row.body,
        }),
      );
      expect(mismatchedDecode._tag).toBe("StoryCodecError");
    }),
);

it.effect.prop(
  "losslessly round-trips generated Story values through UTF-8 BLOB encoding",
  [Story],
  ([story]) =>
    Effect.gen(function* () {
      const blob = yield* encodeStoryBlob(story);
      const decoded = yield* decodeStory(blob);
      expect(decoded).toEqual(story);
    }),
);
