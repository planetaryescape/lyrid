import { execFileSync } from "node:child_process";
import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect";
import {
  type GuestStoryDocument,
  StoryGeneration,
} from "../src/library/LibraryModels";
import { groupParagraphRows } from "../src/reader/GuestReaderCommand";
import {
  NATIVE_READER_MAP_MODULE_NAME,
  NativeReaderMapLive,
} from "../src/reader/NativeReaderMap";
import {
  MAX_READER_MAP_PARAGRAPHS,
  MAX_READER_MAP_UTF16,
  matchReaderParagraphs,
  readerRowIndex,
} from "../src/reader/ReaderMap";
import { StoryId, SwiftUuid } from "../src/story/SwiftPrimitives";

interface Batch {
  readonly query: string;
  readonly paragraphs: ReadonlyArray<ReadonlyArray<string>>;
}

function document(
  fields: Partial<GuestStoryDocument> = {},
): GuestStoryDocument {
  return {
    id: StoryId.make("A1111111-1111-4111-8111-111111111111"),
    rank: 0,
    generation: StoryGeneration.make(0),
    title: "Only the title",
    paragraphs: ["Tea tea", "Another thought", "Blue", "A quiet passage"],
    notes: { "1": "A note about tea", "2": "sky" },
    marks: new Set(),
    position: 0,
    audioPosition: 0,
    finished: false,
    favorite: false,
    summary: "Only the summary",
    ...fields,
  };
}

const nativeLayer = (module: unknown, os = "ios") =>
  NativeReaderMapLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_READER_MAP_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

describe("guest article map", () => {
  it.effect(
    "sends only separate guest fields and the unmodified query, returning ordered unique indices",
    () =>
      Effect.gen(function* () {
        const seen: Array<Batch> = [];
        const result = yield* matchReaderParagraphs(document(), " tea ").pipe(
          Effect.provide(
            nativeLayer({
              async matchParagraphs(batch: Batch) {
                seen.push(batch);
                return { kind: "matched", matches: [true, true, false, false] };
              },
            }),
          ),
        );
        expect(result).toEqual([0, 1]);
        expect(seen).toEqual([
          {
            query: " tea ",
            paragraphs: [
              ["Tea tea"],
              ["Another thought", "A note about tea"],
              ["Blue", "sky"],
              ["A quiet passage"],
            ],
          },
        ]);
      }),
  );

  it.effect(
    "uses note, paragraph-mark and multi-paragraph ink landmarks without changing them",
    () =>
      Effect.gen(function* () {
        const first = SwiftUuid.make("11111111-1111-4111-8111-111111111111");
        const second = SwiftUuid.make("22222222-2222-4222-8222-222222222222");
        const input = document({
          paragraphs: ["Zero", "One", "Two", "Three", "Four", "Unmarked"],
          notes: { "1": "Saved writing" },
          marks: new Set([0]),
          ink: new Map([
            [
              first,
              {
                id: first,
                paragraph: 2,
                text: "Two",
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
                text: "Three Four",
                offset: 0,
                kind: "highlight",
                color: "yellow",
                imported: false,
                pieces: [
                  { paragraph: 3, offset: 0, length: 5 },
                  { paragraph: 4, offset: 0, length: 4 },
                ],
              },
            ],
          ]),
        });
        const before = structuredClone(input);
        const seen: Array<Batch> = [];
        const result = yield* matchReaderParagraphs(input, " \n\t", true).pipe(
          Effect.provide(
            nativeLayer({
              async matchParagraphs(batch: Batch) {
                seen.push(batch);
                return {
                  kind: "matched",
                  matches: [true, true, true, true, true],
                };
              },
            }),
          ),
        );
        expect(result).toEqual([0, 1, 2, 3, 4]);
        expect(seen[0]?.paragraphs).toEqual([
          ["Zero"],
          ["One", "Saved writing"],
          ["Two"],
          ["Three"],
          ["Four"],
        ]);
        expect(input).toEqual(before);
      }),
  );

  it.effect(
    "processes every count-bounded batch, including a match beyond the first batch",
    () =>
      Effect.gen(function* () {
        const sizes: Array<number> = [];
        const result = yield* matchReaderParagraphs(
          document({
            paragraphs: Array.from(
              { length: MAX_READER_MAP_PARAGRAPHS + 1 },
              () => "Tea",
            ),
            notes: {},
          }),
          "tea",
        ).pipe(
          Effect.provide(
            nativeLayer({
              async matchParagraphs(batch: Batch) {
                sizes.push(batch.paragraphs.length);
                return {
                  kind: "matched",
                  matches: batch.paragraphs.map(() => sizes.length === 2),
                };
              },
            }),
          ),
        );
        expect(result).toEqual([MAX_READER_MAP_PARAGRAPHS]);
        expect(sizes).toEqual([MAX_READER_MAP_PARAGRAPHS, 1]);
      }),
  );

  it.effect(
    "bounds total UTF-16 units including the query and never splits a field",
    () =>
      Effect.gen(function* () {
        const text = "𝄞".repeat((MAX_READER_MAP_UTF16 - 2) / 2);
        const seen: Array<Batch> = [];
        const result = yield* matchReaderParagraphs(
          document({
            paragraphs: [text, "𝄞"],
            notes: {},
          }),
          "𝄞",
        ).pipe(
          Effect.provide(
            nativeLayer({
              async matchParagraphs(batch: Batch) {
                seen.push(batch);
                return { kind: "matched", matches: [true] };
              },
            }),
          ),
        );
        expect(result).toEqual([0, 1]);
        expect(seen).toEqual([
          { query: "𝄞", paragraphs: [[text]] },
          { query: "𝄞", paragraphs: [["𝄞"]] },
        ]);
      }),
  );

  it.effect(
    "fails explicitly for an oversized query or paragraph without sending a truncated request",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        for (const { text, query } of [
          { text: "a", query: "q".repeat(MAX_READER_MAP_UTF16 + 1) },
          { text: "a".repeat(MAX_READER_MAP_UTF16), query: "q" },
        ]) {
          const error = yield* Effect.flip(
            matchReaderParagraphs(
              document({
                paragraphs: [text],
                notes: {},
              }),
              query,
            ),
          ).pipe(
            Effect.provide(
              nativeLayer({
                async matchParagraphs() {
                  calls += 1;
                  return { kind: "matched", matches: [] };
                },
              }),
            ),
          );
          expect(error.reason).toBe("too_large");
        }
        expect(calls).toBe(0);
      }),
  );

  it.effect(
    "fails closed without Foundation and does not use a JS approximation",
    () =>
      Effect.gen(function* () {
        for (const os of ["ios", "android"]) {
          const error = yield* Effect.flip(
            matchReaderParagraphs(document(), "tea"),
          ).pipe(Effect.provide(nativeLayer(undefined, os)));
          expect(error.reason).toBe("unavailable");
        }
        expect(
          yield* matchReaderParagraphs(
            document({ paragraphs: [], notes: {} }),
            "",
          ).pipe(Effect.provide(nativeLayer(undefined))),
        ).toEqual([]);
      }),
  );

  it.effect(
    "rejects malformed or truncated replies and sanitizes native failures",
    () =>
      Effect.gen(function* () {
        for (const reply of [
          null,
          { kind: "matched", matches: [true] },
          { kind: "matched", matches: [true, false, false, "yes"] },
          {
            kind: "matched",
            matches: [true, true, true, true],
            query: "private",
          },
          { kind: "matched", matches: Array.from({ length: 129 }, () => true) },
          { kind: "error", reason: "private" },
        ]) {
          const error = yield* Effect.flip(
            matchReaderParagraphs(document(), "private"),
          ).pipe(
            Effect.provide(
              nativeLayer({
                async matchParagraphs() {
                  return reply;
                },
              }),
            ),
          );
          expect(error.reason).toBe("invalid_response");
          expect(JSON.stringify(error)).not.toContain("private");
        }
        for (const asynchronous of [false, true]) {
          const error = yield* Effect.flip(
            matchReaderParagraphs(document(), "private"),
          ).pipe(
            Effect.provide(
              nativeLayer({
                matchParagraphs() {
                  if (asynchronous) return Promise.reject(new Error("private"));
                  throw new Error("private");
                },
              }),
            ),
          );
          expect(error.reason).toBe("failed");
          expect(JSON.stringify(error)).not.toContain("private");
        }
        for (const reason of ["too_large", "invalid_request"]) {
          const error = yield* Effect.flip(
            matchReaderParagraphs(document(), "tea"),
          ).pipe(
            Effect.provide(
              nativeLayer({
                async matchParagraphs() {
                  return { kind: "error", reason };
                },
              }),
            ),
          );
          expect(error.reason).toBe(reason);
        }
      }),
  );

  it.effect(
    "stops later batches on interruption and ignores a late native reply",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const pending = yield* Deferred.make<unknown>();
        const services = yield* Effect.context<never>();
        let calls = 0;
        yield* Effect.gen(function* () {
          const fiber = yield* matchReaderParagraphs(
            document({
              paragraphs: Array.from(
                { length: MAX_READER_MAP_PARAGRAPHS + 1 },
                () => "Tea",
              ),
              notes: {},
            }),
            "tea",
          ).pipe(Effect.forkChild);
          yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);
          expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true);
          yield* Deferred.succeed(pending, {
            kind: "matched",
            matches: Array.from(
              { length: MAX_READER_MAP_PARAGRAPHS },
              () => true,
            ),
          });
          yield* Effect.yieldNow;
          expect(calls).toBe(1);
        }).pipe(
          Effect.provide(
            nativeLayer({
              matchParagraphs() {
                calls += 1;
                Effect.runSyncWith(services)(
                  Deferred.succeed(started, undefined),
                );
                return Effect.runPromiseWith(services)(Deferred.await(pending));
              },
            }),
          ),
        );
      }),
  );

  const oracle = process.env.READER_MAP_ORACLE;
  it.effect.skipIf(oracle === undefined)(
    "compares the full TS adapter and policy with the local Foundation engine",
    () =>
      Effect.gen(function* () {
        if (oracle === undefined) return;
        const input = document({
          paragraphs: [
            "Tea tea",
            "क",
            "कि",
            "कु",
            "κόσμος",
            "Straße",
            "ﬀ",
            "①",
            "Café",
            "Cafe\u0301",
            "Ｔｅａ",
            "blue  sky",
            "blue\nsky",
          ],
          notes: { "1": "note-only", "11": "sky" },
        });
        const cases: ReadonlyArray<readonly [string, ReadonlyArray<number>]> = [
          ["कि", [2]],
          ["कु", [3]],
          ["κοσμοσ", [4]],
          ["STRASSE", [5]],
          ["ff", [6]],
          ["1", [7]],
          ["cafe", [8, 9]],
          ["tea", [0]],
          ["note-only", [1]],
          ["blue sky", []],
          ["Only the title", []],
          ["\u0085tea\u0085", [0]],
          [" \n\t", input.paragraphs.map((_, index) => index)],
        ];
        yield* Effect.gen(function* () {
          for (const [query, expected] of cases) {
            expect(yield* matchReaderParagraphs(input, query)).toEqual(
              expected,
            );
          }
          for (const query of ["\u0301", "\u093F", "\u0E34"]) {
            expect(
              yield* matchReaderParagraphs(
                document({
                  paragraphs: ["Tea", "Other"],
                  notes: {},
                }),
                query,
              ),
            ).toEqual([]);
          }
        }).pipe(
          Effect.provide(
            nativeLayer({
              async matchParagraphs(batch: Batch): Promise<unknown> {
                const reply = execFileSync(oracle, {
                  input: JSON.stringify(batch),
                  encoding: "utf8",
                });
                return Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(
                  reply,
                );
              },
            }),
          ),
        );
      }),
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
    expect([0, 1, 2, 3, 4].map((index) => readerRowIndex(rows, index))).toEqual(
      [0, 1, 1, 2, undefined],
    );
    expect(readerRowIndex([], 0)).toBeUndefined();
  });
});
